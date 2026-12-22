"""The authenticated bridge consumes public season files, never arbitrary URLs."""
import base64
from datetime import date
import gzip
from io import BytesIO
import json
from pathlib import Path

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
    for bad in ["nfl-props/2026/1", "cfb-war/2003/1", f"nfl-phases/{date.today().year + 1}/2", "cfb-war/2026/0"]:
        assert _get(client, bad).status_code == 404
    assert not urls
    assert _get(client, path).json == {"count": 1, "data": [SMITH], "next": None, "panel": "cfb-war"}
    missing = _get(client, "cfb-war/2026/194")
    assert missing.status_code == 200
    assert missing.json == {"count": 0, "data": [], "next": None, "panel": "cfb-war"}
    assert urls == ["https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
                    "cfb_player_war/cfb_player_war_2026.parquet"]


@pytest.mark.parametrize("rows,status", [([SMITH, SMITH], 404), ([SMITH, {**SMITH, "season": 2025}], 502)])
def test_ambiguous_or_mixed_season(client, monkeypatch, rows, status):
    monkeypatch.setattr(releases, "_download", lambda url: _parquet(rows))
    assert _get(client, "cfb-war/2026/5079720").status_code == status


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
        assert _get(client, "nfl-breakdowns/2025/12").status_code == 502
    assert len(calls) == 1


@pytest.mark.parametrize("panel,identity,file,field", [
    ("cfb-war", 5164313, "cfb-player-war.json", "data"),
    ("nfl-breakdowns", 12, "nfl-adjusted-breakdowns.json", "rows"),
    ("nfl-phases", 12, "nfl-special-teams-phase.json", "rows"),
    ("mbb-ledger", 150, "team-adjustment-ledger-college.json.gz", "mbb"),
    ("wbb-ledger", 2579, "team-adjustment-ledger-college.json.gz", "wbb"),
])
def test_authenticated_release_matches_panel_capture(client, monkeypatch, panel, identity, file, field):
    # Same production captures as the Astro render tests. Only the download is stubbed.
    raw = (Path(__file__).resolve().parents[2] / "astro/test/fixtures" / file).read_bytes()
    captures = json.loads(gzip.decompress(raw) if file.endswith(".gz") else raw)[field]
    season = [row for row in captures if row["season"] == 2025]
    key = "player_id" if panel == "cfb-war" else "team_id"
    expected = [row for row in season if str(row[key]) == str(identity)]
    assert expected
    monkeypatch.setattr(releases, "_download", lambda url: _parquet(season))
    result = _get(client, f"{panel}/2025/{identity}")
    assert result.status_code == 200
    assert result.json == {"panel": panel, "data": expected, "count": len(expected), "next": None}


def test_never_retry_a_busy_processor(client):
    import app

    with app._HEAVY:
        response = _get(client, "nfl-phases/2025/12")
    assert response.status_code == 503
    assert response.headers["X-GOP-No-Retry"] == "1"
