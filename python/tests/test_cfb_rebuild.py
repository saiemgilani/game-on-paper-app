"""Real captures and replay provenance are documented in docs/cfb-rebuild-controls.md."""

import gzip
import json
from pathlib import Path

import polars as pl
import pytest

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
    assert story_controls(schedule, summary)["passed"]
    with pytest.raises(ContractError):
        story_controls(schedule, summary[:-1])
    with pytest.raises(ContractError):
        story_controls(schedule, [*summary, summary[0]])
    for row in summary:
        row["pbp_partial"] = not row["pbp_partial"]
    assert len(story_controls(schedule, summary)["failed_controls"]) == 50
    summary = capture()["summary"]
    summary[0]["home_score"] += 1
    assert story_controls(schedule, summary)["failed_controls"] == [summary[0]["game_id"]]


def test_offline_gate_checks_both_games_and_the_historical_stories(tmp_path):
    rows = capture()
    for name, output in (("401858528", "401858528"), ("401866418", "401866418"),
                         ("summary", "story-summary"), ("schedule", "schedule")):
        pl.DataFrame(rows[name]).write_parquet(tmp_path / f"{output}.parquet")
    assert all(report["passed"] for report in candidate(tmp_path))
    rows["401866418"][-1]["wpa"] = None
    pl.DataFrame(rows["401866418"]).write_parquet(tmp_path / "401866418.parquet")
    assert [r["passed"] for r in candidate(tmp_path)] == [True, False, True]
