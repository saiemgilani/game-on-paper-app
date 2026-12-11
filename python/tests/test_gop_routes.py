import sys, pathlib

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import pytest
from flask import Flask

import gop_routes
from telemetry import Telemetry


class SpyTel(Telemetry):
    def __init__(self):
        super().__init__(enabled=True, conn_factory=lambda: None)
        self.pushed = []

    def push(self, table, row):
        self.pushed.append((table, row))


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("GOP_INGEST_KEY", "k")
    tel = SpyTel()
    monkeypatch.setattr(gop_routes, "TEL", tel)
    app = Flask(__name__)
    app.register_blueprint(gop_routes.bp)
    c = app.test_client()
    c.tel = tel
    return c


def test_ingest_requires_key(client):
    r = client.post("/gop/ingest", json={"events": []})
    assert r.status_code == 401
    r = client.post("/gop/ingest", json={"events": []}, headers={"X-GOP-Key": "wrong"})
    assert r.status_code == 401
    # a non-ASCII key is a 401, not a 500 (compare_digest raises on a non-ASCII str; the route compares bytes)
    r = client.post("/gop/ingest", json={"events": []}, headers={"X-GOP-Key": "é"})
    assert r.status_code == 401


def test_ingest_accepts_valid_and_skips_unknown_tables(client):
    r = client.post(
        "/gop/ingest",
        headers={"X-GOP-Key": "k"},
        json={
            "events": [
                {
                    "table": "request_log",
                    "row": {"service": "astro", "path": "/cfb/", "status": 200},
                },
                {"table": "drop_tables", "row": {"evil": 1}},
                {
                    "table": "client_event",
                    "row": {"type": "web_vital", "name": "LCP", "value": 2100},
                },
            ]
        },
    )
    assert r.status_code == 202
    assert r.get_json()["accepted"] == 2
    assert [t for t, _ in client.tel.pushed] == ["request_log", "client_event"]


def test_ingest_accepts_admin_audit_rows(client):
    resp = client.post(
        "/gop/ingest",
        headers={"X-GOP-Key": "k"},
        json={"events": [
            {"table": "admin_audit", "row": {
                "actor": "saiem", "action": "purge-game",
                "detail": "ids=[401856766] tags=[]", "ok": True}},
        ]},
    )
    assert resp.status_code == 202
    assert resp.get_json()["accepted"] == 1


def test_ingest_strips_client_supplied_ts(client):
    client.post(
        "/gop/ingest",
        headers={"X-GOP-Key": "k"},
        json={
            "events": [
                {
                    "table": "request_log",
                    "row": {"service": "astro", "ts": "1999-01-01T00:00:00Z"},
                },
            ]
        },
    )
    _, row = client.tel.pushed[0]
    assert "ts" not in row


def test_ingest_normalizes_invalid_ip_to_none(client):
    r = client.post(
        "/gop/ingest",
        headers={"X-GOP-Key": "k"},
        json={
            "events": [
                {
                    "table": "request_log",
                    "row": {"service": "astro", "ip": "not-an-ip"},
                },
            ]
        },
    )
    assert r.status_code == 202
    _, row = client.tel.pushed[0]
    assert row["ip"] is None


def test_ingest_preserves_valid_ip(client):
    client.post(
        "/gop/ingest",
        headers={"X-GOP-Key": "k"},
        json={
            "events": [
                {
                    "table": "request_log",
                    "row": {"service": "astro", "ip": "9.9.9.9"},
                },
            ]
        },
    )
    _, row = client.tel.pushed[0]
    assert row["ip"] == "9.9.9.9"


def test_admin_requires_key_and_knows_names(client, monkeypatch):
    monkeypatch.setattr(gop_routes, "_q", lambda sql, params=None: [])
    assert client.get("/gop/admin/overview").status_code == 401
    r = client.get("/gop/admin/overview", headers={"X-GOP-Key": "k"})
    assert r.status_code == 200
    assert "reqPerMin" in r.get_json()
    assert client.get("/gop/admin/nope", headers={"X-GOP-Key": "k"}).status_code == 404


def test_customers_reads_only_well_formed_hashes(client, monkeypatch):
    seen = []

    def fake_q(sql, params=None, strict=False):
        seen.append((sql, params))
        return [{"ok": 1}]

    monkeypatch.setattr(gop_routes, "_q", fake_q)
    who = "a" * 32
    r = client.get(f"/gop/admin/customers?who={who},nope,{'B' * 32},'%20OR%201=1", headers={"X-GOP-Key": "k"})
    body = r.get_json()
    assert r.status_code == 200 and body["setup"] is True
    assert set(body) == {"setup", "seen", "signins", "recent", "week"}
    # the hashes ride as one bound array, never in the SQL text
    assert [p for _, p in seen if p] == [{"who": [who]}, {"who": [who]}]
    assert all(who not in sql for sql, _ in seen)


def test_customers_says_not_set_up_until_the_tables_exist(client, monkeypatch):
    # to_regclass() finds no gop.signin_log: not set up. _q is fail-open ([]) with no read-only DSN or the
    # database down: unknown (null), which the panel reports as the host not answering, not as a missing table
    for answer, setup in (([{"ok": False}], False), ([], None)):
        monkeypatch.setattr(gop_routes, "_q", lambda sql, params=None, strict=False: answer if "to_regclass" in sql else [])
        r = client.get(f"/gop/admin/customers?who={'a' * 32}", headers={"X-GOP-Key": "k"})
        assert r.get_json() == {"setup": setup, "seen": [], "signins": [], "recent": [], "week": []}
        r = client.get(f"/gop/admin/customer?who={'a' * 32}", headers={"X-GOP-Key": "k"})
        assert r.get_json() == {"setup": setup, "seen": None, "signins": [], "errors": []}


def test_a_read_that_fails_after_the_setup_check_is_not_reported_as_no_activity(client, monkeypatch):
    # the table is there, then the database drops: every later strict read answers None, not []
    monkeypatch.setattr(gop_routes, "_q", lambda sql, params=None, strict=False: [{"ok": True}] if "to_regclass" in sql else None if strict else [])
    r = client.get(f"/gop/admin/customers?who={'a' * 32}", headers={"X-GOP-Key": "k"})
    assert r.get_json() == {"setup": None, "seen": [], "signins": [], "recent": [], "week": []}
    r = client.get(f"/gop/admin/customer?who={'a' * 32}", headers={"X-GOP-Key": "k"})
    assert r.get_json() == {"setup": None, "seen": None, "signins": [], "errors": []}
    # the errors read alone failing (fail-open, []) leaves the sign-ins that loaded, and "not set up" stays "not set up"
    def errors_down(sql, params=None, strict=False):
        return [] if "error_log" in sql else [{"ok": True, "ts": "t"}]
    monkeypatch.setattr(gop_routes, "_q", errors_down)
    got = client.get(f"/gop/admin/customer?who={'a' * 32}", headers={"X-GOP-Key": "k"}).get_json()
    assert got["setup"] is True and got["signins"] == [{"ok": True, "ts": "t"}] and got["errors"] == []
    # and _q itself: no read-only DSN is [] for the fail-open panels, None for a strict caller
    monkeypatch.undo()
    monkeypatch.delenv("GOP_PG_DSN_RO", raising=False)
    assert gop_routes._q("SELECT 1") == [] and gop_routes._q("SELECT 1", strict=True) is None


def test_customer_detail_binds_the_hash_and_refuses_anything_else(client, monkeypatch):
    seen = []

    def fake_q(sql, params=None, strict=False):
        seen.append((sql, params))
        return [{"ok": True, "first_seen": "2026-12-11T00:00:00Z", "source": "signin"}]

    monkeypatch.setattr(gop_routes, "_q", fake_q)
    r = client.get("/gop/admin/customer?who=ann@example.com", headers={"X-GOP-Key": "k"})
    assert r.get_json() == {"setup": False, "seen": None, "signins": [], "errors": []} and seen == []
    who = "0123456789abcdef" * 2
    body = client.get(f"/gop/admin/customer?who={who}", headers={"X-GOP-Key": "k"}).get_json()
    assert body["setup"] is True and body["seen"]["source"] == "signin"
    assert [p for _, p in seen if p] == [{"who": who}] * 3
    assert "context->>'who' = %(who)s" in seen[-1][0]

