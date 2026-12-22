"""The authenticated bridge consumes public season files, never arbitrary URLs."""
import base64
from io import BytesIO

import polars as pl
import pytest

import preview_releases as releases


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "test-release")
    import app

    monkeypatch.setattr(app, "HTTP_TOKEN", "test-release")
    monkeypatch.setattr(releases, "_cache", {k: releases.OrderedDict() for k in releases.PANELS})
    return app.app.test_client()


def _get(client, path):
    headers = {"Authorization": "Bearer " + base64.b64encode(b"test-release").decode()}
    return client.get("/preview-release/" + path, headers=headers)


def _parquet(rows):
    data = BytesIO()
    pl.DataFrame(rows).write_parquet(data)
    data.seek(0)
    return data


# A projection of cfb_player_war_2026.parquet (Jeremiah Smith, 2026-12-22 capture).
SMITH = {"season": 2026, "player_id": 5079720, "team_id": 194, "war": 1.4895122607835714}


def test_auth_scope_and_reuse(client, monkeypatch):
    urls = []

    def download(url):
        urls.append(url)
        return _parquet([SMITH])

    monkeypatch.setattr(releases, "_download", download)
    path = "cfb-war/2026/5079720"
    assert client.get("/preview-release/" + path).status_code == 401
    for bad in ["nfl-props/2026/1", "cfb-war/2003/1", "nfl-phases/2099/2", "cfb-war/2026/0"]:
        assert _get(client, bad).status_code == 404
    assert not urls
    assert _get(client, path).json == {"count": 1, "data": [SMITH], "next": None, "panel": "cfb-war"}
    assert _get(client, "cfb-war/2026/194").status_code == 404
    assert urls == ["https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
                    "cfb_player_war/cfb_player_war_2026.parquet"]


@pytest.mark.parametrize("rows", [[SMITH, SMITH], [SMITH, {**SMITH, "season": 2025}]])
def test_ambiguous_or_mixed_season(client, monkeypatch, rows):
    monkeypatch.setattr(releases, "_download", lambda url: _parquet(rows))
    assert _get(client, "cfb-war/2026/5079720").status_code == 404


def test_invalid_redirect_never_followed(client, monkeypatch):
    calls = []

    def redirect(url, **kwargs):
        calls.append(url)
        res = releases.requests.Response()
        res.status_code = 302
        res.headers["Location"] = "https://example.org/not-a-release"
        res._content_consumed = True
        return res

    monkeypatch.setattr(releases.requests, "get", redirect)
    for _ in range(2):
        assert _get(client, "nfl-breakdowns/2025/12").status_code == 404
    assert len(calls) == 1
