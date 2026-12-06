"""require_auth_token (lane G12, ACC-2026-0183): the bearer token is compared in constant time, and a wrong,
missing, malformed or empty token is a 401, whatever the interpreter's -O flag."""
import base64
import hmac
import importlib

import pytest


@pytest.fixture
def app_mod(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    import app as mod

    importlib.reload(mod)
    return mod


def _bearer(raw: bytes) -> dict:
    return {"Authorization": "Bearer " + base64.b64encode(raw).decode()}


def _call(mod, headers):
    guarded = mod.require_auth_token(lambda: "ok")
    with mod.app.test_request_context("/", headers=headers):
        return guarded()


def test_the_right_token_passes_through_compare_digest(app_mod, monkeypatch):
    seen = []
    real = hmac.compare_digest

    def spy(a, b):
        seen.append((a, b))
        return real(a, b)

    monkeypatch.setattr(app_mod.hmac, "compare_digest", spy)
    assert _call(app_mod, _bearer(b"secret")) == "ok"
    assert seen == [("secret", "secret")]


@pytest.mark.parametrize("headers", [
    _bearer(b"secreT"),
    _bearer(b"secret2"),
    _bearer(b""),
    {"Authorization": "Bearer not-base64!!"},
    {"Authorization": "Bearer"},
    {},
])
def test_anything_else_is_401(app_mod, headers):
    res = _call(app_mod, headers)
    assert res[1] == 401


def test_an_unset_token_matches_nothing(app_mod, monkeypatch):
    monkeypatch.setattr(app_mod, "HTTP_TOKEN", "")
    assert _call(app_mod, _bearer(b""))[1] == 401
    monkeypatch.setattr(app_mod, "HTTP_TOKEN", None)
    assert _call(app_mod, _bearer(b"secret"))[1] == 401
