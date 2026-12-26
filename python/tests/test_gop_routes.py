import pathlib
import sys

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
    monkeypatch.setattr(c, "tel", tel, raising=False)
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


def test_customers_reads_only_well_formed_addresses_from_a_post_body(client, monkeypatch):
    seen = []

    def fake_q(sql, params=None, strict=False):
        seen.append((sql, params))
        return [{"ok": 1}]

    monkeypatch.setattr(gop_routes, "_q", fake_q)
    who = "ann@x.org"
    asked = f"{who},nope,a@b@c,' OR 1=1,x y@z.org"
    r = client.post("/gop/admin/customers", json={"who": asked}, headers={"X-GOP-Key": "k"})
    body = r.get_json()
    assert r.status_code == 200 and body["setup"] is True
    assert set(body) == {"setup", "seen", "signins", "recent", "week"}
    # the addresses ride as one bound array, never in the SQL text
    assert [p for _, p in seen if p] == [{"who": [who]}, {"who": [who]}]
    assert all(who not in sql for sql, _ in seen)
    # an address in a URL is refused outright: access logs keep URLs
    for name in ("customers", "customer"):
        assert client.get(f"/gop/admin/{name}?who={who}", headers={"X-GOP-Key": "k"}).status_code == 405
    # nor read from the URL of a POST
    seen.clear()
    client.post(f"/gop/admin/customers?who={who}", data="not json", headers={"X-GOP-Key": "k"})
    assert all(who not in str(params) for _, params in seen)
    # a body that is not an object, or a `who` that is not text, reads nobody rather than failing
    seen.clear()
    for bad in ([who], {"who": [who]}, {"who": 7}):
        assert client.post("/gop/admin/customers", json=bad, headers={"X-GOP-Key": "k"}).status_code == 200
    assert [p for _, p in seen if p] == []


def test_customers_says_not_set_up_until_the_tables_exist(client, monkeypatch):
    # to_regclass() finds no gop.signin_log: not set up. _q is fail-open ([]) with no read-only DSN or the
    # database down: unknown (null), which the panel reports as the host not answering, not as a missing table
    for answer, setup in (([{"ok": False}], False), ([], None)):
        monkeypatch.setattr(gop_routes, "_q", lambda sql, params=None, strict=False: answer if "to_regclass" in sql else [])
        r = client.post("/gop/admin/customers", json={"who": "ann@x.org"}, headers={"X-GOP-Key": "k"})
        assert r.get_json() == {"setup": setup, "seen": [], "signins": [], "recent": [], "week": []}
        r = client.post("/gop/admin/customer", json={"who": "ann@x.org"}, headers={"X-GOP-Key": "k"})
        assert r.get_json() == {"setup": setup, "seen": None, "signins": [], "errors": []}


def test_a_read_that_fails_after_the_setup_check_is_not_reported_as_no_activity(client, monkeypatch):
    # the table is there, then the database drops: every later strict read answers None, not []
    monkeypatch.setattr(gop_routes, "_q", lambda sql, params=None, strict=False: [{"ok": True}] if "to_regclass" in sql else None if strict else [])
    r = client.post("/gop/admin/customers", json={"who": "ann@x.org"}, headers={"X-GOP-Key": "k"})
    assert r.get_json() == {"setup": None, "seen": [], "signins": [], "recent": [], "week": []}
    r = client.post("/gop/admin/customer", json={"who": "ann@x.org"}, headers={"X-GOP-Key": "k"})
    assert r.get_json() == {"setup": None, "seen": None, "signins": [], "errors": []}
    # the errors read alone failing (fail-open, []) leaves the sign-ins that loaded, and "not set up" stays "not set up"
    def errors_down(sql, params=None, strict=False):
        return [] if "error_log" in sql else [{"ok": True, "ts": "t"}]
    monkeypatch.setattr(gop_routes, "_q", errors_down)
    got = client.post("/gop/admin/customer", json={"who": "ann@x.org"}, headers={"X-GOP-Key": "k"}).get_json()
    assert got["setup"] is True and got["signins"] == [{"ok": True, "ts": "t"}] and got["errors"] == []
    # and _q itself: no read-only DSN is [] for the fail-open panels, None for a strict caller
    monkeypatch.undo()
    monkeypatch.delenv("GOP_PG_DSN_RO", raising=False)
    assert gop_routes._q("SELECT 1") == [] and gop_routes._q("SELECT 1", strict=True) is None


def test_customer_detail_binds_the_address_and_the_key_and_refuses_anything_else(client, monkeypatch):
    seen = []

    def fake_q(sql, params=None, strict=False):
        seen.append((sql, params))
        return [{"ok": True, "first_seen": "2026-12-11T00:00:00Z", "source": "signin"}]

    monkeypatch.setattr(gop_routes, "_q", fake_q)
    def ask(body):
        return client.post("/gop/admin/customer", json=body, headers={"X-GOP-Key": "k"}).get_json()

    assert ask({"who": "0123456789abcdef" * 2}) == {"setup": False, "seen": None, "signins": [], "errors": []} and seen == []
    who, key = "ann@example.com", "0123456789abcdef" * 2
    body = ask({"who": who, "key": key})
    assert body["setup"] is True and body["seen"]["source"] == "signin"
    # the sign-in log by address; error_log, which carries the customerKey, by key
    assert [p for _, p in seen if p] == [{"who": who}, {"who": who}, {"key": key}]
    assert "context->>'who' = %(key)s" in seen[-1][0]
    # no well-formed key: the errors are not read, the sign-ins still are
    seen.clear()
    assert ask({"who": who, "key": "ann@example.com"})["errors"] == []
    assert not any("error_log" in sql for sql, _ in seen)


def test_the_queries_tab_runs_only_files_from_its_directory(client, monkeypatch):
    names = [q["name"] for q in client.get("/gop/admin/queries", headers={"X-GOP-Key": "k"}).get_json()["queries"]]
    assert {"top_routes", "top_ips", "errors_by_route", "web_vitals_by_page", "signins_by_method_day",
            "new_customers_by_week", "feature_events_by_tier", "slowest_upstream", "rollout_fallbacks",
            "espn_stall_recovery"} <= set(names)
    ran = []
    monkeypatch.setattr(gop_routes, "_run_query", lambda sql: ran.append(sql) or (["a"], [[1]], False))
    # a name is looked up in the listing, never joined into a path, and never run as SQL
    for bad in ["", "nope", "../2026-12-11_signin_log", "top_routes.sql", "SELECT 1", "top_routes; DROP TABLE x"]:
        r = client.get("/gop/admin/query", query_string={"name": bad}, headers={"X-GOP-Key": "k"})
        assert r.get_json() == {"ok": False, "error": "unknown query"}
    assert ran == []
    got = client.get("/gop/admin/query?name=top_routes", headers={"X-GOP-Key": "k"}).get_json()
    assert got["ok"] is True and got["columns"] == ["a"] and got["rows"] == [[1]] and got["truncated"] is False
    assert got["title"].startswith("Top routes") and len(ran) == 1 and "gop.request_log" in ran[0]
    # it could not run (no read-only DSN, a missing table, the timeout): said, not a 500 and not an empty table
    monkeypatch.setattr(gop_routes, "_run_query", lambda sql: None)
    got = client.get("/gop/admin/query?name=top_routes", headers={"X-GOP-Key": "k"}).get_json()
    assert got["ok"] is False and "did not run" in got["error"]
    assert client.get("/gop/admin/query?name=top_routes").status_code == 401


def test_every_named_query_is_one_read_only_statement():
    files = gop_routes._query_files()
    assert files
    for name, path in files.items():
        sql = open(path, encoding="utf-8").read()
        assert gop_routes._query_title(path), name  # the tab's label
        body = "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--")).strip()
        assert body.upper().startswith(("SELECT", "WITH")), name
        assert ";" not in body, name  # one statement
        # its own LIMIT, inside the cap: the driver loads a whole result before _run_query cuts it
        last = body.splitlines()[-1].split()
        assert last[0].upper() == "LIMIT" and int(last[1]) <= gop_routes._QUERY_ROWS, name


def test_run_query_without_a_database_and_cell_values(monkeypatch):
    import datetime
    import decimal
    import ipaddress

    monkeypatch.delenv("GOP_PG_DSN_RO", raising=False)
    assert gop_routes._run_query("SELECT 1") is None
    when = datetime.datetime(2026, 12, 11, 9, 30, tzinfo=datetime.timezone.utc)
    assert [gop_routes._cell(v) for v in [None, True, 3, 1.5, "x", when, when.date(), decimal.Decimal("2.50"),
                                          ipaddress.ip_address("203.0.113.7")]] == [
        None, True, 3, 1.5, "x", "2026-12-11T09:30:00+00:00", "2026-12-11", 2.5, "203.0.113.7"]
    # NaN is not JSON: a real column holding one must not break the whole answer
    assert gop_routes._cell(float("nan")) == "nan" and gop_routes._cell(float("inf")) == "inf"
    # jsonb and arrays as JSON, not Python's repr
    assert gop_routes._cell({"a": [1, None]}) == '{"a": [1, null]}' and gop_routes._cell(["x", when.date()]) == '["x", "2026-12-11"]'


def test_run_query_limits_itself_inside_the_transaction_and_drops_a_failed_connection(monkeypatch):
    import types

    calls, conns = [], []

    class Cur:
        description = [types.SimpleNamespace(name="n")]

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, sql):
            calls.append(sql)
            if sql == "SLOW":
                raise RuntimeError("canceling statement due to statement timeout")

        def fetchmany(self, n):
            calls.append(("fetchmany", n))
            return [(i,) for i in range(n)]

    class Tx:
        def __enter__(self):
            calls.append("begin")

        def __exit__(self, *a):
            calls.append("end")
            return False

    class Conn:
        closed = False

        def execute(self, sql):
            calls.append(("conn", sql))

        def transaction(self):
            return Tx()

        def cursor(self):
            return Cur()

        def close(self):
            self.closed = True
            calls.append("close")

    monkeypatch.setitem(sys.modules, "psycopg", types.SimpleNamespace(connect=lambda dsn, **kw: conns.append(Conn()) or conns[-1]))
    monkeypatch.setenv("GOP_PG_DSN_RO", "dsn")
    monkeypatch.setattr(gop_routes, "_ro_conn", None)
    cols, rows, truncated = gop_routes._run_query("SELECT n")
    # a new connection gets the panels' 15 s bound; the query's own limits are set inside the transaction, before
    # the query, and end with it
    assert calls == [("conn", "SET statement_timeout = 15000"), "begin", "SET LOCAL statement_timeout = 5000", "SET LOCAL transaction_read_only = on", "SELECT n",
                     ("fetchmany", 1001), "end"]
    assert cols == ["n"] and len(rows) == 1000 and rows[-1] == [999] and truncated is True
    # a timeout or an error: None, and the shared connection is closed and replaced, so no setting can linger on it
    calls.clear()
    assert gop_routes._run_query("SLOW") is None
    assert calls[-2:] == ["end", "close"] and gop_routes._ro_conn is None and conns[0].closed
    calls.clear()
    assert gop_routes._run_query("SELECT n") is not None and len(conns) == 2
    assert calls[0] == ("conn", "SET statement_timeout = 15000")  # the replacement is bounded too


def test_digest_says_unavailable_not_zero(client, monkeypatch):
    def fake_q(sql, params=None, strict=False):
        if "to_regclass" in sql:
            return [{"ok": True}]
        if "signin_log" in sql:
            return [{"ok": 4, "failed": 1}]
        if "customer_seen" in sql:
            # a new customer is a first entitlement row; a first sign-in is counted apart
            assert "source = 'entitlement'" in sql and "source = 'signin'" in sql
            return [{"new": 2, "signin": 7}]
        if "request_log" in sql:
            return None
        # a cron task's failure is its own list, never a top error
        if "service = 'cron'" in sql:
            return [{"message": "the daily digest: boom", "n": 1}]
        assert "service <> 'cron'" in sql
        # a message is cut for grouping at a space, so the digest's scrub never meets half an address
        assert "regexp_replace(left(message, 300)" in sql and "left(message, 120)" not in sql
        return [{"message": "boom", "service": "astro", "n": 3}]
    monkeypatch.setattr(gop_routes, "_q", fake_q)
    got = client.get("/gop/admin/digest", headers={"X-GOP-Key": "k"}).get_json()
    assert got["signins"] == {"ok": 4, "failed": 1} and got["new_customers"] == 2 and got["first_signins"] == 7
    assert got["errors"] == [{"message": "boom", "service": "astro", "n": 3}] and got["slow"] is None
    assert got["cron_failed"] == [{"message": "the daily digest: boom", "n": 1}]
    # the sign-in tables not applied yet: those two parts are null, the rest still answer
    monkeypatch.setattr(gop_routes, "_q", lambda sql, params=None, strict=False: [{"ok": False}] if "to_regclass" in sql else [])
    got = client.get("/gop/admin/digest", headers={"X-GOP-Key": "k"}).get_json()
    assert got["signins"] is None and got["new_customers"] is None and got["first_signins"] is None
    assert got["errors"] == [] and got["cron_failed"] == []



class _FakeRw:
    """A writer connection: the setup check answers (`fn`, `made`), the function `rows`; records each call."""

    def __init__(self, made=True, rows=3, boom=None, fn=None):
        self.made, self.rows, self.boom, self.calls = made, rows, boom, []
        self.fn = made if fn is None else fn

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def execute(self, sql, params=None):
        if self.boom:
            raise self.boom
        self.calls.append((sql, params))
        row = (self.fn, self.made) if "to_regprocedure" in sql else (self.rows,)
        return type("Cur", (), {"fetchone": lambda _self: row})()


def test_forget_erases_or_moves_through_the_function(client, monkeypatch):
    conn = _FakeRw()
    monkeypatch.setattr(gop_routes, "_rw_connect", lambda dsn: conn)
    monkeypatch.setenv("GOP_PG_DSN", "postgres://w")
    def post(body, key="k"):
        return client.post("/gop/forget", json=body, headers={"X-GOP-Key": key})

    until = "2026-12-11T20:00:00.000Z"
    assert post({"who": "a@x.org", "to": None, "until": until}, key="no").status_code == 401
    # only an address the Worker's isEmail would take (a long local part is one: see below)
    for bad in ({"who": "nope", "until": until}, {"who": "a@b", "until": until}, {"who": "a@b.co" + "x" * 250, "until": until}, {"who": "a@x.org", "to": "x,y@z", "until": until},
                {"who": "a@x.org", "until": "yesterday"}, {"who": "a@x.org", "until": "2026-12-11T20:00:00"},
                {"who": ["a@x.org"], "until": until}, {"who": "a@x.org", "to": ["b@x.org"], "until": until}):
        assert post(bad).status_code == 400
    assert conn.calls == []
    r = post({"who": "a@x.org", "to": None, "until": until})
    assert r.status_code == 200 and r.get_json() == {"ok": True, "rows": 3}
    sql, params = conn.calls[-1]
    assert sql == "SELECT gop.forget_signins(%s, %s, %s)" and params[:2] == ("a@x.org", None)
    assert params[2].isoformat() == "2026-12-11T20:00:00+00:00"
    assert post({"who": "a@x.org", "to": "b@x.org", "until": until}).get_json()["ok"] is True
    assert conn.calls[-1][1][:2] == ("a@x.org", "b@x.org")
    long = "x" * 70 + "@x.org"
    assert post({"who": long, "to": None, "until": until}).status_code == 200 and conn.calls[-1][1][0] == long


def test_forget_with_nothing_stored_is_done_and_a_database_down_is_503(client, monkeypatch):
    def post():
        return client.post("/gop/forget", json={"who": "a@x.org", "until": "2026-12-11T20:00:00Z"}, headers={"X-GOP-Key": "k"})

    monkeypatch.delenv("GOP_PG_DSN", raising=False)
    assert post().status_code == 503  # no writer DSN: kept for the night, never read as erased
    monkeypatch.setenv("GOP_PG_DSN", "postgres://w")
    conn = _FakeRw(made=False)
    monkeypatch.setattr(gop_routes, "_rw_connect", lambda dsn: conn)
    assert post().get_json() == {"ok": True, "rows": 0}  # the SQL was never applied
    assert len(conn.calls) == 1
    monkeypatch.setattr(gop_routes, "_rw_connect", lambda dsn: _FakeRw(fn=False))
    assert post().status_code == 503  # tables without the function: kept for the night, never read as done
    monkeypatch.setattr(gop_routes, "_rw_connect", lambda dsn: _FakeRw(boom=RuntimeError("a@x.org down")))
    r = post()
    assert r.status_code == 503 and r.get_json() == {"ok": False}  # the Worker keeps it for the night
