"""Regression checks using Game on Paper's captured play and season rows."""

import json
from pathlib import Path

import pytest

from tools import cfb_coverage
from tools.cfb_coverage import ranking, stories
from tools.nfl_usage import ContractError, Row
from tools.preview_parity import compare

HERE = Path(__file__).parent
ASTRO = HERE.parents[1] / "astro" / "test" / "fixtures"


def capture(name):
    return json.loads((ASTRO / f"{name}.json").read_bytes())


@pytest.mark.parametrize("file,field,key", [
    ("nfl-adjusted-breakdowns", "rows", "team_id"),
    ("nfl-special-teams-phase", "rows", "team_id"),
    ("cfb-player-war", "data", "player_id"),
])
def test_preview_season_contract(file, field, key):
    rows = [r for r in capture(file)[field] if r["season"] == 2025]
    page = {"data": rows[::-1], "next": None, "count": len(rows)}
    assert compare(rows, page, key, 2025)["passed"]
    changed = [{**rows[0], key: str(rows[0][key])}, *rows[1:]]
    assert compare(rows, {**page, "data": changed}, key, 2025)["passed"]
    metric = next(k for k, v in rows[0].items() if type(v) is float)
    changed[0][metric] = str(rows[0][metric])
    assert compare(rows, {**page, "data": changed}, key, 2025)["changes"] == {metric: 1}
    for bad in ({"count": 0}, {"next": "page"}, {"data": rows + rows, "count": 2 * len(rows)}):
        with pytest.raises(ContractError):
            compare(rows, {**page, **bad}, key, 2025)


def test_historical_controls_need_an_explicit_marker_and_the_schedule_final():
    story = capture("game-story-cfb-partial-302450005")["summary"]
    game = {"game_id": story["game_id"], "completed": True, "home_id": 5, "away_id": 2226,
            "home_points": 31, "away_points": 32}

    def read(path):
        return [game] if path.startswith("schedule?") else [story]

    assert stories(2010, read)["passed"]
    def incomplete(path):
        if path.startswith("schedule?"):
            return [game, {"game_id": 401874295, "completed": True}]
        return [story]

    assert not stories(2010, incomplete)["passed"]
    story["away_score"] = 31
    assert stories(2010, read)["score_conflicts"] == [302450005]
    del story["pbp_partial"]
    result = stories(2010, read)
    assert not result["passed"] and result["partial"] is None


def test_live_rank_is_independent_of_page_order_and_rejects_missing_values():
    plays: list[Row] = json.loads((HERE / "fixtures" / "cfb_extreme_plays.json").read_bytes())
    for row in plays:
        row["season"] = 2026
    target = next(r for r in plays if int(r["id"]) == 401874295199)

    def read(path):
        if "&id=" in path:
            return [target]
        metric = "wpa" if "&wpa__" in path else "EPA"
        if "__isnull" in path:
            return [r for r in plays if r[metric] is None]
        return [r for r in plays if r[metric] is not None and r[metric] < target[metric]]

    result = ranking(2026, 401874295, 401874295199, read)
    assert result["passed"] and result["wpa"]["rank_among_scored"] == 37
    assert result["EPA"]["rank_among_scored"] == 7
    next(r for r in plays if r is not target)["wpa"] = None
    incomplete = ranking(2026, 401874295, 401874295199, read)
    assert not incomplete["passed"]
    assert incomplete["wpa"]["rank_among_scored"] == 37
    assert incomplete["wpa"]["worst_rank_if_missing_lower"] == 38
    assert incomplete["wpa"]["missing_plays"] == [
        {"game": 401856634, "play": 401856634101889101, "missing_fields": ["wpa"]},
    ]
    assert incomplete["EPA"]["worst_rank_if_missing_lower"] == 7

    def backfill(path):
        result = read(path)
        if "wpa__lt" in path:
            next(r for r in plays if r["wpa"] is None)["wpa"] = -0.9
        return result

    with pytest.raises(ContractError, match="missing plays changed"):
        ranking(2026, 401874295, 401874295199, backfill)


def test_moving_cut_discards_the_entire_report(monkeypatch, capsys):
    first = {"cfb.pbp": "2026-12-22T15:02:21.130598+00:00"}
    versions = iter([first, {**first, "cfb.pbp": "2026-12-22T15:03:29.175923+00:00"}])
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: next(versions))
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *_: {"passed": True, "play": 401874295199})
    monkeypatch.setattr(cfb_coverage, "stories", lambda *_: {"passed": True})
    monkeypatch.setattr(cfb_coverage, "live_control", lambda *_: {"passed": True})
    assert cfb_coverage.main() == 1
    assert json.loads(capsys.readouterr().out) == {
        "error": "feed changed during coverage check", "passed": False,
    }


def test_same_timestamp_different_cut_cannot_be_certified(monkeypatch, capsys):
    plays = json.loads((HERE / "fixtures" / "cfb_extreme_plays.json").read_bytes())
    monkeypatch.setattr(cfb_coverage, "revisions", lambda: {"cfb.pbp": "2026-12-22T15:02:21.130598+00:00"})
    monkeypatch.setattr(cfb_coverage, "rows", lambda _: plays)
    monkeypatch.setattr(cfb_coverage, "ranking", lambda *args: {"passed": bool(args[-1]("pbp?season=2026"))})
    monkeypatch.setattr(cfb_coverage, "stories", lambda *_: {"passed": True, "controls": list(cfb_coverage.CONTROLS)})
    monkeypatch.setattr(cfb_coverage, "live_control", lambda *_: {"passed": True})
    monkeypatch.delenv("CFB_COVERAGE_SHA256", raising=False)
    assert cfb_coverage.main() == 1
    first = json.loads(capsys.readouterr().out.splitlines()[0])
    assert not first["snapshot_matched"]
    monkeypatch.setenv("CFB_COVERAGE_SHA256", first["cut_sha256"])
    plays.reverse()
    assert cfb_coverage.main() == 0
    capsys.readouterr()
    plays[0]["EPA"] = None
    assert cfb_coverage.main() == 1
    assert json.loads(capsys.readouterr().out) == {
        "error": "content differs from frozen coverage cut", "passed": False,
    }
