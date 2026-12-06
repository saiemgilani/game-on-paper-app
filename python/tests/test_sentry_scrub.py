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
