"""The estimated CPOE on the real NFL game test_usage_box_route processes (401872922), and what it leaves alone."""

import polars as pl
import pytest

import play_text_cpoe
from tests.test_usage_box_route import process_capture

SPANS = ("q1", "q2", "h1", "q3", "q4", "h2")


@pytest.fixture(scope="module")
def games():
    """The processed game with the estimate, and without it."""
    with_it = process_capture("nfl", lambda *_: None)
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(play_text_cpoe, "nfl_play_text_cpoe", None)
        without = process_capture("nfl", lambda *_: None)
    return with_it, without


def test_each_passer_without_a_cpoe_gets_an_estimate(games):
    rows = {r["passer_player_name"]: r for r in games[0]["advBoxScore"]["pass"]}
    # the values astro/test/liveCpoe.test.ts renders
    assert (rows["Trevor Lawrence"]["CPOE_est"], rows["Trevor Lawrence"]["CPOE_est_att"]) == (0.1369, 23)
    assert (rows["Deshaun Watson"]["CPOE_est"], rows["Deshaun Watson"]["CPOE_est_att"]) == (0.0773, 21)
    assert all(r["CPOE"] is None for r in rows.values())


def test_the_windows_add_up_to_the_game(games):
    body = games[0]
    for full in body["advBoxScore"]["pass"]:
        att = {
            key: sum(r.get("CPOE_est_att", 0) for r in box["pass"] if r["passer_player_name"] == full["passer_player_name"])
            for key, box in body["advBoxScoreSpans"].items()
        }
        assert set(att) == set(SPANS)
        assert att["h1"] + att["h2"] == att["q1"] + att["q2"] + att["q3"] + att["q4"] == full["CPOE_est_att"]


def test_nothing_else_in_the_box_changes(games):
    with_it, without = games
    boxes = [with_it["advBoxScore"], *with_it["advBoxScoreSpans"].values()]
    for row in (r for box in boxes for r in box["pass"]):
        row.pop("CPOE_est", None)
        row.pop("CPOE_est_att", None)
    assert with_it["advBoxScore"] == without["advBoxScore"]
    assert with_it["advBoxScoreSpans"] == without["advBoxScoreSpans"]


def test_a_row_with_its_own_cpoe_keeps_it(monkeypatch):
    monkeypatch.setattr(play_text_cpoe, "nfl_play_text_cpoe", lambda plays: pytest.fail("nothing to estimate"))
    rows = [{"pos_team": 30, "passer_player_name": "Trevor Lawrence", "CPOE": 0.05}]
    play_text_cpoe.add_estimates(rows, pl.DataFrame())
    assert rows == [{"pos_team": 30, "passer_player_name": "Trevor Lawrence", "CPOE": 0.05}]
