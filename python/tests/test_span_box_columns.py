"""The per-window boxes and situational stats are built from a frame without the columns that
code never reads (``span_box_columns.UNREAD``), and come out identical.

Runs the real processors on the two committed final games (CFB 400869270, 637 play
columns; NFL 401872922, 583). Equality on two games cannot see a column that only
another game's plays would use, so the last test reads the installed
sportsdataverse's own code instead: a pin bump that starts reading a dropped
column fails there, naming it.
"""

import json
from contextlib import nullcontext

import polars as pl
import pytest

import football_pipeline
import span_box
from sportsdataverse.cfb.cfb_opponent_adjust import flag_garbage_time
from span_box_columns import UNREAD
from tests.test_usage_box_route import GAMES, PROCESSORS
from tools import span_box_columns as columns_tool

LEAGUES = ("cfb", "nfl")


class _Recorder:
    """The processed game, recording the width of every frame a box is built from."""

    def __init__(self, game):
        self._game, self.plays_frame, self.widths = game, game.plays_frame, []

    def create_box_score(self, frame):
        self.widths.append(frame.width)
        return self._game.create_box_score(frame)


@pytest.fixture(scope="module")
def processed():
    games = {}
    for league in LEAGUES:
        cls, fetch = PROCESSORS[league]
        game = cls(gameId=GAMES[league])
        getattr(game, fetch)()
        game.run_processing_pipeline()
        games[league] = game
    return games


def _text(box):
    return json.dumps(box, sort_keys=True, default=str)


@pytest.mark.parametrize("league", LEAGUES)
def test_every_window_matches_the_full_width_build(processed, league):
    game = processed[league]
    frame = game.plays_frame
    expected = {}
    for key in ("q1", "q2", "h1", "q3", "q4", "h2", "ot"):
        plays = frame.filter(span_box.parse_span(key)[1])
        if plays.height:
            expected[key] = game.create_box_score(plays)
    boxes = span_box.all_span_boxes(game)
    assert list(boxes) == list(expected)
    assert len(boxes) >= 6
    for key, box in expected.items():
        assert _text(boxes[key]) == _text(box), key
    clock = span_box.parse_span("2700-900")
    assert _text(span_box.spanned_box(game, "2700-900")[0]) == _text(game.create_box_score(frame.filter(clock[1])))


@pytest.mark.parametrize("league", LEAGUES)
def test_the_non_garbage_box_matches_the_full_width_build(processed, league):
    game = processed[league]
    flagged = flag_garbage_time(game.plays_frame)
    box = span_box.non_garbage_box(game)
    if not flagged["garbage_time"].any():
        assert box is None
        return
    kept = flagged.filter(~pl.col("garbage_time")).drop("garbage_time")
    assert _text(box) == _text(game.create_box_score(kept))


@pytest.mark.parametrize("league", LEAGUES)
def test_windows_are_built_from_the_narrow_frame(processed, league):
    game = _Recorder(processed[league])
    span_box.all_span_boxes(game)
    span_box.spanned_box(game, "q1")
    assert game.widths and max(game.widths) <= game.plays_frame.width / 2


@pytest.mark.parametrize("league", LEAGUES)
def test_window_situational_stats_match_from_the_narrow_frame(processed, league, monkeypatch):
    game = processed[league]
    frame = game.plays_frame
    build, widths = football_pipeline.situational_stats.create_situational_stats, []

    def recorded(plays, *args, **kwargs):
        widths.append(plays.width)
        return build(plays, *args, **kwargs)

    monkeypatch.setattr(football_pipeline.situational_stats, "create_situational_stats", recorded)
    payload = {}
    football_pipeline.FootballGame(
        league, GAMES[league], game, payload, lambda stage: nullcontext()
    )._add_window_summaries()
    stats = payload["situationalStatsSpans"]
    assert len(stats) >= 6
    home, away = frame["homeTeamId"][0], frame["awayTeamId"][0]
    for key, block in stats.items():
        wide = build(frame, home, away, window_expr=span_box.parse_span(key)[1])
        assert _text(block) == _text(wide), key
    assert max(widths) <= frame.width / 2


@pytest.mark.parametrize("league", LEAGUES)
def test_no_dropped_column_is_named_by_the_window_code(processed, league):
    game = processed[league]
    read = columns_tool.columns_read(type(game), game.plays_frame.columns)
    assert not sorted(read & UNREAD), "run: uv run python -m tools.span_box_columns --write"


def test_a_class_the_window_code_uses_counts_with_all_its_methods():
    """A call on another object can't be traced to its method, so none of its columns are dropped."""

    class Helper:
        def total(self, plays):
            return plays["helper_only_column"]

        @property
        def label(self):
            return "helper_label_column"

    Helper.__module__ = "sportsdataverse.helper"
    methods = columns_tool._methods(Helper)
    assert Helper.total in methods and Helper.label.fget in methods
    assert columns_tool._methods(Helper()) == methods
    assert columns_tool._methods(pl.DataFrame) == []


def test_the_generated_file_holds_any_column_name_as_data():
    names = {'x"\nraise SystemExit("ran")\n"', "plain_column"}
    scope = {}
    exec(columns_tool.render(names), scope)
    assert scope["UNREAD"] == names
