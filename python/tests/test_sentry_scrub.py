"""The API's Sentry scrubbing (sentry_scrub.py): no email, cookie or token reaches Sentry."""

import json
import logging

import pytest

import sentry_scrub
from sentry_scrub import FILTERED, scrub_event, scrub_string

TOKEN = "a1" * 32


def test_scrubber_strips_an_email_a_cookie_and_a_token():
    out = scrub_event(
        {
            "message": "no entitlement for fan@example.com",
            "user": {"email": "fan@example.com", "ip_address": "1.2.3.4"},
            "request": {
                "url": f"https://api.gameonpaper.com/cfb/401/process?t={TOKEN}",
                "query_string": f"t={TOKEN}",
                "cookies": {"gop_pro": TOKEN},
                "headers": {
                    "Authorization": f"Bearer {TOKEN}",
                    "Cookie": f"gop_pro={TOKEN}",
                    "User-Agent": "UA",
                },
                "data": '{"email": "fan@example.com"}',
            },
            "breadcrumbs": {
                "values": [{"message": f"GET /x?token={TOKEN} for fan%40example.com"}]
            },
            "extra": {
                "dsn": "postgresql://gop:" + "hunter2" + "@10.0.0.3/gop",
                "note": f"kv pro:tok:{TOKEN}",
            },
        }
    )
    blob = json.dumps(out)
    assert "fan@example.com" not in blob and "fan%40example.com" not in blob
    assert TOKEN not in blob and "hunter2" not in blob
    assert "user" not in out
    assert out["request"] == {
        "url": "https://api.gameonpaper.com/cfb/401/process",
        "headers": {"Authorization": FILTERED, "Cookie": FILTERED, "User-Agent": "UA"},
    }
    assert out["message"] == f"no entitlement for {FILTERED}"


def test_rules_match_the_worker():
    hook = "https://discord.com/api/webhooks/123456789012345678/" + "x" * 60
    assert (
        scrub_string(hook)
        == f"https://discord.com/api/webhooks/123456789012345678/{FILTERED}"
    )
    assert scrub_string("Set-Cookie: __Host-gop_pro_auth=abc; gop_preview=v1.sig") == (
        f"Set-Cookie: __Host-gop_pro_auth={FILTERED}; gop_preview={FILTERED}"
    )
    assert scrub_string("/pro/auth?t=abc&x=1") == f"/pro/auth?t={FILTERED}&x=1"
    assert scrub_string("sdv_orch failed") == "sdv_orch failed"
    assert scrub_string("game 401856682 ok") == "game 401856682 ok"
    assert scrub_string("checkout ck_" + "Z9" * 15) == f"checkout {FILTERED}"


def test_a_credential_assigned_in_free_text_is_filtered():
    # the G9 smoke test (Sentry GAMEONPAPER-2) sent this message and `token=abc123` arrived as written
    assert scrub_string(
        "G9 test event 2 (runtime=api): fan@example.com token=abc123 should arrive scrubbed"
    ) == f"G9 test event 2 (runtime=api): {FILTERED} token={FILTERED} should arrive scrubbed"
    assert scrub_string("retry api_key=k1 db_password=p2, session_id=s3; x-access-key=a4") == (
        f"retry api_key={FILTERED} db_password={FILTERED}, session_id={FILTERED}; x-access-key={FILTERED}"
    )
    assert scrub_string("Client_Secret=abc") == f"Client_Secret={FILTERED}"
    # a quoted value is filtered whole, separators and spaces included
    assert scrub_string('cfg password="hunter 2, x" next') == f"cfg password={FILTERED} next"
    assert scrub_string("opt token='a,b;c#d' end") == f"opt token={FILTERED} end"
    # credential fields beyond the bare stems, and a name run longer than 64 characters
    assert scrub_string("x signature=s1 authorization_code=c2 oauth_state=o3 secret_key=k4 password_hash=h5") == (
        f"x signature={FILTERED} authorization_code={FILTERED} oauth_state={FILTERED} "
        f"secret_key={FILTERED} password_hash={FILTERED}"
    )
    long_name = "a" * 70 + "_token="
    assert scrub_string(f"x {long_name}abc") == f"x {long_name}{FILTERED}"
    # mid-sentence (at the very start the query-parameter rule reads `name=` as a bare query string)
    for kept in (
        "upstream status_code=404 game_id=401856682",
        "usage input_tokens=1200 cache_key=cfb:401",
        "x monkey=1 keystone=2",
        "tag runtime=api",
        "x tokens=3 signatures_seen=2 keyword=k",
    ):
        assert scrub_string(kept) == kept


def test_a_long_name_run_without_an_equals_sign_stays_linear():
    import time

    run = "a" * 9_000 + " "
    unclosed = 'x token="' + "a" * 9_000
    many = 'token="a ' * 1_000
    # ~100 ms when linear; a quadratic name or value scan takes seconds on even one of these strings
    t0 = time.perf_counter()
    for _ in range(20):
        scrub_string(run)
        scrub_string(unclosed)
        scrub_string(many)
    assert time.perf_counter() - t0 < 1.0


def test_truncation_is_linear_and_cuts_at_a_delimiter():
    import time

    s = "a" * 9_999 + "=" + "b" * 5_000
    t0 = time.perf_counter()
    for _ in range(100):
        scrub_string(s)
    assert time.perf_counter() - t0 < 1.0
    assert scrub_string("x " * 6_000).endswith(" …[truncated]")
    # a secret straddling the cut is dropped whole, not left half-matched
    straddle = "x " * 4_995 + "ghp_" + "Q" * 40
    out = scrub_string(straddle)
    assert "ghp_" not in out and "QQQQ" not in out and out.endswith("…[truncated]")


def test_no_dsn_is_a_no_op(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    assert sentry_scrub.init_sentry() is False


def test_a_bad_dsn_fails_open(monkeypatch):
    """A malformed DSN must not crash the API at import: init_sentry logs and returns False."""
    pytest.importorskip("sentry_sdk")
    monkeypatch.setenv("SENTRY_DSN", "not-a-dsn")
    assert sentry_scrub.init_sentry() is False


def test_ipv4_literals_in_free_text():
    assert scrub_string("[python] 203.0.113.9 GET /x 200") == f"[python] {FILTERED} GET /x 200"
    assert scrub_string("from 10.0.0.3.") == f"from {FILTERED}."
    assert scrub_string("sportsdataverse 0.5.12 ok") == "sportsdataverse 0.5.12 ok"


def test_the_gop_key_header_is_dropped():
    out = scrub_event({"request": {"headers": {"X-GOP-Key": "k" * 40, "Accept": "*/*"}}})
    assert out["request"]["headers"] == {"X-GOP-Key": FILTERED, "Accept": "*/*"}


def test_a_flask_error_reaches_sentry_scrubbed(monkeypatch):
    """End to end: a real sentry_sdk client and Flask integration, a captured transport, a failing route."""
    sentry_sdk = pytest.importorskip("sentry_sdk")
    from flask import Flask
    from sentry_sdk.transport import Transport

    sent = []

    class Capture(Transport):
        def capture_envelope(self, envelope):
            for item in envelope.items:
                if item.type == "event":
                    sent.append(item.payload.json)

    opts = sentry_scrub.sentry_options("https://k@o1.ingest.us.sentry.io/2")
    sentry_sdk.init(**opts, transport=Capture)
    # the SDK itself resolved every key-value category to "off" (in sdk 3, False there would mean a denylist)
    dc = sentry_sdk.get_client().options["data_collection"]
    assert (
        dc["user_info"] is False
        and dc["http_bodies"] == []
        and dc["stack_frame_variables"] is False
    )
    assert (
        dc["cookies"]["mode"]
        == dc["url_query_params"]["mode"]
        == dc["http_headers"]["request"]["mode"]
        == "off"
    )
    try:
        app = Flask(__name__)

        @app.route("/boom")
        def boom():
            logging.getLogger("gop").info("looking up fan@example.com")
            raise RuntimeError(f"no row for fan@example.com (token {TOKEN})")

        client = app.test_client()
        client.set_cookie("gop_pro", TOKEN)
        resp = client.get(
            f"/boom?t={TOKEN}&email=fan@example.com",
            headers={"Authorization": f"Bearer {TOKEN}", "X-Real-IP": "1.2.3.4"},
        )
        assert resp.status_code == 500
        sentry_sdk.flush()
    finally:
        sentry_sdk.get_client().close()
    assert sent, "no event was sent"
    blob = json.dumps(sent)
    assert "fan@example.com" not in blob
    assert TOKEN not in blob
    assert "1.2.3.4" not in blob
    assert "RuntimeError" in blob


def test_origin_key_and_forwarded_visitor_ip_are_dropped():
    headers = {"X-GOP-Origin": "a" * 64, "X-GOP-Client-IP": "67.183.195.118", "X-GOP-Client-Net": "2001:db8:aa:bb::/64", "Accept": "*/*"}
    out = scrub_event({"request": {"headers": headers}})
    assert out["request"]["headers"] == {"X-GOP-Origin": FILTERED, "X-GOP-Client-IP": FILTERED, "X-GOP-Client-Net": FILTERED, "Accept": "*/*"}


def test_owner_ids_are_filtered_in_a_log_line_a_path_and_a_constraint_error():
    line = "could not fetch the account for gh:octocat (timeout)"
    assert scrub_string(line) == f"could not fetch the account for {FILTERED} (timeout)"
    assert scrub_string("Key (owner)=(stripe:evt1) already exists") == f"Key (owner)=({FILTERED}) already exists"
    assert scrub_string("owner email:fan@example.com gone") == f"owner {FILTERED} gone"
    url = "https://data.sportsdataverse.org/v1/admin/accounts/gh:octocat/tier"
    assert scrub_event({"request": {"url": url}})["request"]["url"] == url.replace("gh:octocat", FILTERED)
    assert scrub_string("GET /v1/admin/accounts/gh%3Aoctocat/tier") == f"GET /v1/admin/accounts/{FILTERED}/tier"
    # a label followed by a space, and a scheme, are not owner ids
    for kept in ("email: sent", "see https://example.org/x", "stage gh: done"):
        assert scrub_string(kept) == kept


def test_no_session_counts_are_sent():
    """Errors only: the client the SDK builds from these options has session tracking off."""
    sentry_sdk = pytest.importorskip("sentry_sdk")
    client = sentry_sdk.Client(**sentry_scrub.sentry_options("https://k@o1.ingest.sentry.io/1"))
    try:
        assert client.options["auto_session_tracking"] is False
    finally:
        client.close()
