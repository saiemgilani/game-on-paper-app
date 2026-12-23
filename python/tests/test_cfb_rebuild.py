"""Real captures and replay provenance are documented in docs/cfb-rebuild-controls.md."""

import gzip
import json
from pathlib import Path

import polars as pl
import pytest

from tools.cfb_coverage import stories
from tools.cfb_rebuild import candidate, story_controls
from tools.cfb_shootouts import check_sequence, shootout
from tools.nfl_usage import ContractError

FIXTURE = Path(__file__).parent / "fixtures" / "cfb_rebuild.json.gz"


def capture():
    return json.loads(gzip.decompress(FIXTURE.read_bytes()))


@pytest.mark.parametrize("game", [401858528, 401866418])
def test_final_sequence_needs_complete_probabilities_and_correct_teams(game):
    frame = pl.DataFrame(capture()[str(game)])
    assert shootout(game, frame.reverse())["passed"]
    assert not shootout(game, frame.tail(6))["passed"]
    assert not shootout(game, frame.with_columns(pl.col("id") + 1))["passed"]
    for key, value in (("wpa", None), ("game_play_number", 1), ("homeScore", 0), ("season", 2025)):
        with pytest.raises(ValueError):
            check_sequence(game, frame.with_columns(pl.lit(value).alias(key)))


def test_hidden_probability_jump_between_two_correctly_priced_plays_is_rejected():
    plays = capture()["401858528"]
    # The away attempt's WPA, both perspectives and the score still agree within the play.
    plays[-2]["home_wp_after"] += 0.01
    plays[-2]["wp_after"] -= 0.01
    plays[-2]["wpa"] -= 0.01
    with pytest.raises(ValueError, match="broken probability chain"):
        check_sequence(401858528, pl.DataFrame(plays))


def test_partial_and_full_story_controls_match_the_schedule():
    rows = capture()
    summary = rows["summary"]
    schedule = rows["schedule"]
    periods = rows["periods"]
    assert story_controls(schedule, summary, periods)["passed"]
    with pytest.raises(ContractError):
        story_controls(schedule, summary[:-1], periods)
    with pytest.raises(ContractError):
        story_controls(schedule, [*summary, summary[0]], periods)
    for row in summary:
        row["pbp_partial"] = not row["pbp_partial"]
    result = story_controls(schedule, summary, periods)
    assert not result["passed"] and len(result["failed_controls"]) == 50
    summary = capture()["summary"]
    summary[0]["home_score"] += 1
    result = story_controls(schedule, summary, periods)
    assert not result["passed"] and result["failed_controls"] == [summary[0]["game_id"]]


def test_matching_markers_cannot_hide_incorrect_stories_or_periods():
    rows = capture()
    schedule, periods = rows["schedule"], rows["periods"]
    for key in ("n_periods", "margin", "winner_team_id", "loser_team_id", "decided", "overtime", "periods_agree"):
        summary = capture()["summary"]
        summary[0][key] = None
        result = story_controls(schedule, summary, periods)
        assert not result["passed"] and result["failed_controls"] == [summary[0]["game_id"]]
    assert story_controls(schedule, rows["summary"], periods[::-1])["passed"]
    for changed in (periods[:-1], [*periods, periods[0]], [{**periods[0], "away_cum": 1}, *periods[1:]]):
        assert not story_controls(schedule, rows["summary"], changed)["passed"]


def test_whole_game_also_needs_final_score_and_correct_periods():
    rows = capture()
    game = 401628333
    final = next(row for row in rows["schedule"] if row["game_id"] == game)
    story = next(row for row in rows["summary"] if row["game_id"] == game)

    def read(path):
        return [final] if path.startswith("schedule?") else [story]

    assert stories(2024, read)["passed"]
    story["n_periods"] = 4
    result = stories(2024, read)
    assert not result["passed"] and result["failed_controls"] == [game]
    story["n_periods"] = 5
    story["home_score"] = 27
    result = stories(2024, read)
    assert not result["passed"] and result["score_conflicts"] == [game]


def test_reversed_2024_bowl_teams_are_distinct_from_score_errors():
    # /v1/cfb/schedule and game_story_summary for the Myrtle Beach Bowl.
    game = 401677085
    final = {"game_id": game, "completed": True, "home_id": 2636, "away_id": 324,
             "home_points": 44, "away_points": 15}
    story = {"game_id": game, "home_team_id": 324, "away_team_id": 2636, "home_score": 15, "away_score": 44}

    def read(path):
        return [final] if path.startswith("schedule?") else [story]

    story["pbp_partial"] = False
    report = stories(2024, read)
    assert not report["passed"] and report["team_conflicts"] == [game]
    assert report["score_conflicts"] == []
    story["away_score"] = 43
    report = stories(2024, read)
    assert not report["passed"] and report["score_conflicts"] == report["team_conflicts"] == [game]


def test_offline_gate_checks_both_games_and_the_historical_stories(tmp_path):
    rows = capture()
    for name, output in (("401858528", "401858528"), ("401866418", "401866418"),
                         ("periods", "story-periods"), ("summary", "story-summary"), ("schedule", "schedule")):
        pl.DataFrame(rows[name]).write_parquet(tmp_path / f"{output}.parquet")
    assert all(report["passed"] for report in candidate(tmp_path))
    rows["401866418"][-1]["wpa"] = None
    pl.DataFrame(rows["401866418"]).write_parquet(tmp_path / "401866418.parquet")
    assert [r["passed"] for r in candidate(tmp_path)] == [True, False, True]
