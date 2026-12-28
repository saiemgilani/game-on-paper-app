"""ESPN finals paired with the served CFB play feeds (fixture README)."""

import inspect
import json
from pathlib import Path

import polars as pl
import pytest

import game_story

FIXTURES = Path(__file__).parent / "fixtures" / "game_story"


def sample(game):
    headers = json.loads((FIXTURES / "cfb_story_headers.json").read_text())
    competition = next(h for h in headers if int(h["id"]) == game)
    plays = pl.read_parquet(FIXTURES / "cfb_story_controls.parquet").filter(pl.col("game_id") == game)
    return competition, plays


@pytest.mark.parametrize(("game", "periods", "home", "away", "winner"), [
    (302450005, 3, 31, 32, 2226),
    (272580024, 2, 37, 0, 24),
    (401628333, 5, 34, 27, 238),
])
def test_cfb_final_keeps_the_actual_period_scores(game, periods, home, away, winner):
    competition, plays = sample(game)
    competition["competitors"].reverse()
    final = game_story._cfb_final(competition)
    assert final is not None
    assert final.select("game_id", "home_points", "away_points").row(0) == (game, home, away)
    if periods < 4 and "schedule" not in inspect.signature(game_story.cfb_game_story).parameters:
        with pytest.warns(UserWarning, match="partial play-by-play"):
            assert game_story.football(plays, "cfb", True, competition=competition) is None
        return
    story = game_story.football(plays, "cfb", True, competition=competition)
    assert story and story["edges"]
    summary = story["summary"]
    assert summary["winner_team_id"] == winner
    assert (summary["home_score"], summary["away_score"]) == (home, away)
    assert summary.get("pbp_partial", False) is (periods < 4)
    assert summary["n_periods"] == len(story["periods"]) == periods
    last = story["periods"][-1]
    assert (last["home_cum"], last["away_cum"]) == plays.select("homeScore", "awayScore").row(-1)


def test_cfb_final_rejects_ambiguous_or_missing_scores():
    competition, plays = sample(302450005)
    assert game_story.football(plays, "cfb", False, competition=competition) is None
    home, away = competition["competitors"]
    assert game_story._cfb_final({**competition, "competitors": [away, away]}) is None
    assert game_story._cfb_final({**competition, "competitors": [home, None]}) is None
    for bad in (None, "31.0", -1, False, "1" * 20):
        home["score"] = bad
        assert game_story._cfb_final(competition) is None
