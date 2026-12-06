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
                "dsn": "postgresql://gop:hunter2@10.0.0.3/gop",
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


def test_no_dsn_is_a_no_op(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    assert sentry_scrub.init_sentry() is False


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
