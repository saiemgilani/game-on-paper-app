"""require_auth_token (lane G12, ACC-2026-0183): the bearer token is compared in constant time, and a wrong,
missing, malformed or empty token is a 401, whatever the interpreter's -O flag."""

import base64
import hmac
import importlib
import os
import subprocess
import sys
from pathlib import Path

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


@pytest.mark.parametrize(
    "headers",
    [
        _bearer(b"secreT"),
        _bearer(b"secret2"),
        _bearer(b""),
        {"Authorization": "Bearer not-base64!!"},
        {"Authorization": "Bearer"},
        {},
    ],
)
def test_anything_else_is_401(app_mod, headers):
    res = _call(app_mod, headers)
    assert res[1] == 401


# "!!" is not base64: b64decode drops it and returns b"", so the token is "" and, with an empty expected token,
# compare_digest("", "") would be True. Only the `not HTTP_TOKEN` guard refuses it.
EMPTY_TOKEN = {"Authorization": "Bearer !!"}


def test_an_unset_token_matches_nothing(app_mod, monkeypatch):
    monkeypatch.setattr(app_mod, "HTTP_TOKEN", "")
    assert _call(app_mod, EMPTY_TOKEN)[1] == 401
    monkeypatch.setattr(app_mod, "HTTP_TOKEN", None)
    assert _call(app_mod, EMPTY_TOKEN)[1] == 401


def _run_O(script: str, token: str) -> subprocess.CompletedProcess:
    env = {**os.environ, "PYTHON_HTTP_TOKEN": token}
    return subprocess.run(
        [sys.executable, "-O", "-c", script],
        cwd=Path(__file__).parents[1],
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
    )


def test_python_dash_O_refuses_to_start_without_a_token():
    out = _run_O("import app", "")
    assert out.returncode != 0 and "PYTHON_HTTP_TOKEN not provided" in out.stderr, (
        out.stderr[-2000:]
    )


def test_python_dash_O_still_checks():
    """`python -O` strips asserts: the token check must not be one."""
    # no assert in the script either: -O strips those too
    script = (
        "import app, base64, sys\n"
        "if __debug__: sys.exit('not running under -O')\n"
        "def call(h):\n"
        "    with app.app.test_request_context('/', headers=h):\n"
        "        return app.require_auth_token(lambda: 'ok')()\n"
        "if call({'Authorization': 'Bearer ' + base64.b64encode(b'secret').decode()}) != 'ok': sys.exit('right token refused')\n"
        "for h in [{'Authorization': 'Bearer !!'}, {'Authorization': 'Bearer ' + base64.b64encode(b'x').decode()}, {}]:\n"
        "    r = call(h)\n"
        "    if not (isinstance(r, tuple) and r[1] == 401): sys.exit(f'not refused: {h}')\n"
        "print('ok')\n"
    )
    out = _run_O(script, "secret")
    assert out.returncode == 0 and out.stdout.strip().endswith("ok"), out.stderr[-2000:]
