"""Read-only source tracing, using rows projected from the Dec 27 2026 releases."""

from collections import Counter
from hashlib import sha256
from io import BytesIO

import polars as pl
import pytest
import requests
from urllib3.exceptions import ProtocolError

from tools import source_trace as trace
from tools.nfl_usage import ContractError, ServingHTTPError

# espn_nfl_adv_player_usage, adv_player_usage_2026.parquet, sha256 027f3caa1549.
ROWS = [dict(zip(("season", "game_id", *trace.COLUMNS[trace.CREDITS]), row, strict=True)) for row in [
    (2026, 401872656, 2, 17, "2991662", 5, 4),
    (2026, 401872656, 2, 26, "2977187", 3, 2),
    (2026, 401873141, 2, 3, "2973405", 3, 2),
    (2026, 401873141, 2, 9, "3054212", 6, 5),
]]


def test_raw_download_failure_is_redacted_and_other_controls_still_run(monkeypatch, capsys):
    def probe(source, *_):
        if source == trace.CREDITS:
            raise ProtocolError("private transport detail")
        return {"passed": True}

    monkeypatch.setattr(trace, "trace", probe)
    assert trace.main() == 1
    output = capsys.readouterr().out
    assert len(output.splitlines()) == len(trace.CONTROLS)
    assert "ProtocolError" in output and "private transport detail" not in output


def test_travel_values_matter_even_when_both_team_ids_match():
    # CFB 2026 game_locations release 0d466d1370fb, first game for Auburn.
    row = dict(season=2026, game_id=401856636, team_id=2, opponent_id=239, is_home=True, neutral_site=True,
               dist_from_home_km=163.3931391527408, tz_shift_from_home=1.0, rest_days=None,
               travel_km=163.3931391527408, tz_shift=1.0)
    source = "cfb/game_locations"
    release = trace.signatures([row], source, 2026)
    for name, value in (("is_home", False), ("neutral_site", False), ("travel_km", None),
                        ("dist_from_home_km", 0), ("rest_days", 0), ("tz_shift", -1), ("tz_shift_from_home", None)):
        page = {"data": [{**row, name: value}], "count": 1, "next": None}
        assert trace.compare(release, page, source, 2026)["changedGames"] == 1
    for name, value in (("travel_km", -1), ("is_home", 1), ("rest_days", True), ("tz_shift", float("nan"))):
        with pytest.raises(ContractError):
            trace.signatures([{**row, name: value}], source, 2026)


def test_missing_game_is_distinct_from_partial_side():
    def check(rows):
        release = trace.signatures(ROWS, trace.CREDITS, 2026)
        return trace.compare(release, {"count": len(rows), "next": None, "data": rows}, trace.CREDITS, 2026)

    assert check(ROWS[::-1])["passed"]
    report = check(ROWS[:1])
    assert report["firstMissingGames"] == [401873141]
    assert report["firstChangedGames"] == [401872656]
    assert report["releaseOnlyRows"] == 3 and not report["passed"]
    assert not check([*ROWS, ROWS[0]])["passed"]
    with pytest.raises(ContractError, match="season"):
        check([dict(ROWS[0], season=2025)])
    with pytest.raises(ContractError, match="incomplete"):
        trace.compare(Counter(), {"count": 4, "next": "cursor", "data": ROWS}, trace.CREDITS, 2026)


def test_missing_api_retains_verified_release_but_not_moving_source(monkeypatch):
    # The 2026 men's national title game from mbb_ncaa_tournament_games.parquet.
    frame = pl.DataFrame({"game_id": [401856600], "season": [2026], "winner_score": [69], "loser_score": [63]})
    buffer = BytesIO()
    frame.write_parquet(buffer)
    blob = buffer.getvalue()
    asset = {"updated_at": "2026-12-25T03:53:36Z", "digest": "sha256:" + sha256(blob).hexdigest()}

    def absent(path):
        raise ServingHTTPError("serving API HTTP 404")

    monkeypatch.setattr(trace, "api", absent)
    monkeypatch.setattr(trace, "download", lambda *_: blob)
    monkeypatch.setattr(trace, "metadata", lambda *_: asset)
    monkeypatch.setattr(trace, "stamps", lambda: {})
    control = next(c for c in trace.CONTROLS if c[0] == "mbb/ncaa_tournament_games")
    result = trace.trace(*control)
    assert result["releaseRows"] == 1 and result["error"] == "serving API HTTP 404"
    assert result["ingested"] is None and not result["passed"]
    for error in (requests.Timeout, requests.ConnectionError, ProtocolError, ValueError):
        def unavailable(path, kind=error):
            raise kind("private transport detail")

        monkeypatch.setattr(trace, "api", unavailable)
        failed = trace.trace(*control)
        assert failed["error"] == error.__name__ and not failed["passed"]
        assert failed["releaseRows"] == 1 and failed["digest"] == asset["digest"]
        assert failed["published"] == asset["updated_at"]
    moving = iter([{}, {"mbb.ncaa_tournament_games": asset["updated_at"]}])
    monkeypatch.setattr(trace, "stamps", lambda: next(moving))
    with pytest.raises(ContractError, match="source changed"):
        trace.trace(*control)
