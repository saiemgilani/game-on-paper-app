"""Exercise the monitor with the app's captured season rows."""

import json
from pathlib import Path

import pytest

from tools import nfl_usage
from tools.nfl_usage import BOARDS, ContractError, MAX_BYTES, compare, download, timestamp

FIXTURE = Path(__file__).resolve().parents[2] / "astro/test/fixtures/nfl-season-usage.json"
SEASONS = json.loads(FIXTURE.read_text(encoding="utf-8"))
CLEAN = SEASONS["2025"]["usage_players"]
STALE = SEASONS["2026"]["usage_players"]
CORRECTED = SEASONS["2026"]["corrected"]


def page(rows):
    return {"count": len(rows), "data": rows, "next": None}


def test_credits_with_two_null_ids_and_an_assigned_player():
    assert len(BOARDS) == 11
    assert compare("usage_players", 2025, CLEAN, page(CLEAN[::-1]))["passed"]


def test_preseason_only_player_and_mixed_credits():
    result = compare("usage_players", 2026, CORRECTED, page(STALE))
    assert not result["passed"]
    assert (result["extra"], result["missing"], result["changed"]) == (1, 0, 1)
    assert result["fields"]["games"] == result["fields"]["touch_share"] == 1
    assert "Bennett" not in json.dumps(result)
    assert compare("usage_players", 2026, STALE, page(CORRECTED))["missing"] == 1


def test_matching_game_counts_are_insufficient():
    first, *rest = CLEAN
    for bad in (True, None, "1", 0):
        changed = [dict(first, touches=bad), *rest]
        result = compare("usage_players", 2025, CLEAN, page(changed))
        assert not result["passed"]
        assert result["fields"] == {"touches": 1}


def test_identity_schema_and_paging_errors_fail_closed():
    first, *rest = CLEAN
    for invalid in (
        page([]), page([first, *CLEAN]), page([dict(first, player_name=""), *rest]),
        page([dict(first, season=2026), *rest]), page([{}, *rest]),
        dict(page(CLEAN), next="more"), dict(page(CLEAN), count=1),
    ):
        with pytest.raises(ValueError):
            compare("usage_players", 2025, CLEAN, invalid)


def test_timestamps_must_identify_an_instant_and_large_assets_are_refused_before_download():
    assert timestamp("2026-12-22T15:22:53Z")
    assert timestamp("2026-12-22T02:31:11.304590+00:00")
    assert not any(timestamp(value) for value in (None, {}, "2026-12-22", "invalid"))
    for size in (0, -1, MAX_BYTES + 1):
        with pytest.raises(ContractError, match="size"):
            download("", {"size": size})


def test_metadata_outage_preserves_every_board_result(monkeypatch, capsys):
    def unavailable(path):
        raise ContractError("serving API HTTP 503")

    monkeypatch.setattr(nfl_usage, "api", unavailable)
    monkeypatch.setattr(nfl_usage, "check", lambda table, season: {"passed": True, "release": len(CLEAN)})
    assert nfl_usage.main(2025) == 1
    results = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [result["table"] for result in results] == list(BOARDS)
    assert all(result["release"] == len(CLEAN) and not result["passed"] for result in results)


@pytest.mark.parametrize("still_moving", [False, True])
def test_retry_only_the_changing_board(monkeypatch, capsys, still_moving):
    times = iter(["2026-12-21T02:31:11Z", "2026-12-22T02:31:11Z"] * 2)
    calls = []

    def stamps():
        datasets = {"nfl." + name: "2026-12-22T02:31:11Z" for name in BOARDS}
        if still_moving or not calls:
            datasets["nfl.usage_players"] = next(times)
        return datasets

    def inspect(table, season):
        calls.append(table)
        return {"passed": True}

    monkeypatch.setattr(nfl_usage, "stamps", stamps)
    monkeypatch.setattr(nfl_usage, "check", inspect)
    assert nfl_usage.main(2026) == int(still_moving)
    assert calls.count("usage_players") == 2 and len(calls) == len(BOARDS) + 1
    assert ("ingest changed" in capsys.readouterr().out) == still_moving


def test_changed_release_retry(monkeypatch, capsys):
    def stamps():
        return {"nfl." + name: "2026-12-22T02:31:11Z" for name in BOARDS}

    attempts = []

    def changing(table, season):
        if table == "usage_teams":
            attempts.append(table)
            if len(attempts) == 1:
                raise nfl_usage.ReleaseChanged("release changed during comparison")
        return {"passed": True}

    monkeypatch.setattr(nfl_usage, "stamps", stamps)
    monkeypatch.setattr(nfl_usage, "check", changing)
    assert nfl_usage.main(2026) == 0
    assert len(attempts) == 2
    assert len(capsys.readouterr().out.splitlines()) == len(BOARDS)


def test_disappearing_asset_is_retryable(monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace

    monkeypatch.setattr(nfl_usage.requests, "get", lambda *args, **kwargs: nullcontext(SimpleNamespace(status_code=404)))
    with pytest.raises(nfl_usage.ReleaseChanged):
        download("https://github.com/", {"size": 1})


def test_default_board_and_individual_reads(monkeypatch):
    import gzip
    from urllib.parse import parse_qs, urlparse

    capture = FIXTURE.with_name("usage-board-nfl-2025.json.gz")
    with gzip.open(capture, "rt", encoding="utf-8") as stream:
        release = json.load(stream)["usage_players"]
    board = list(release)
    calls = []

    def reader(path):
        query = parse_qs(urlparse(path).query)
        assert query["season"] == ["2025"]
        assert urlparse(path).path == "nfl/usage_players"
        if "player_id" in query:
            calls.append(query["player_id"][0])
            return page([r for r in release if r["player_id"] == calls[-1]])
        assert query["opportunities__gte"] == ["30"]
        assert query["order"] == ["-touch_share"]
        assert query["limit"] == ["150"]
        assert set(query["select"][0].split(",")) == set(release[0])
        return page(board)

    monkeypatch.setattr(nfl_usage, "api", reader)
    result = nfl_usage.reader_views(2025, release)
    assert result["passed"] and 2 <= len(calls) <= 4
    board[0], board[1] = board[1], board[0]
    result = nfl_usage.reader_views(2025, release)
    assert result["wrong_ranks"] == 2 and not result["passed"]
    board[0] = board[1]
    with pytest.raises(ContractError, match="duplicate"):
        nfl_usage.reader_views(2025, release)


def test_thin_board_includes_last_qualifier_and_full_profile(monkeypatch):
    import gzip
    from urllib.parse import parse_qs, urlparse

    stints = json.loads((Path(__file__).parent / "fixtures/nfl_usage_stints.json").read_text(encoding="utf8"))
    with gzip.open(FIXTURE.with_name("usage-board-nfl-2025.json.gz"), "rt", encoding="utf8") as stream:
        leader, last = json.load(stream)["usage_players"][::149]
    requested = []
    release = [leader, last, *stints]
    profiles = list(release)

    def reader(path):
        query = parse_qs(urlparse(path).query)
        assert query["season"] == ["2025"]
        if "player_id" in query:
            requested.append(query["player_id"][0])
            return page([r for r in profiles if r["player_id"] == requested[-1]])
        return page([leader, stints[0], last])

    monkeypatch.setattr(nfl_usage, "api", reader)
    assert nfl_usage.reader_views(2025, release)["passed"]
    assert requested == [leader["player_id"], last["player_id"], stints[0]["player_id"]]
    profiles.pop()
    result = nfl_usage.reader_views(2025, release)
    assert not result["passed"] and result["wrong_profiles"] == 1


def test_reader_failure_preserves_aggregate_diagnostics(monkeypatch):
    def offline(*args):
        raise ContractError("serving API HTTP 503")

    monkeypatch.setattr(nfl_usage, "reader_views", offline)
    result = compare("usage_players", 2026, CORRECTED, page(STALE))
    nfl_usage.add_views(result, 2026, CORRECTED)
    assert result["extra"] == 1 and result["changed"] == 1
    assert result["views"]["error"] == "serving API HTTP 503"
    assert not result["passed"]
    result = compare("usage_players", 2026, CORRECTED, page(CORRECTED))
    nfl_usage.add_views(result, 2026, CORRECTED)
    assert not result["passed"]


def test_download_deadline_closes_slow_stream(monkeypatch):
    from unittest.mock import MagicMock

    response = MagicMock(status_code=200)
    response.__enter__.return_value = response
    response.raw.read1.return_value = b"x"
    clock = iter([0, 1, 2, 3, nfl_usage.DOWNLOAD_DEADLINE_S])
    monkeypatch.setattr(nfl_usage, "time", MagicMock(monotonic=lambda: next(clock)))
    monkeypatch.setattr(nfl_usage.requests, "get", lambda *args, **kwargs: response)
    with pytest.raises(ContractError, match="deadline"):
        download("unused", {"size": 200})
    assert response.raw.read1.call_count == 2
    response.__exit__.assert_called_once()
