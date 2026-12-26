"""The per-window boxes and situational stats are built from a frame with only the columns
that code can read (``span_box_columns.columns_read``), and come out identical.

Runs the real processors on the two committed final games (CFB 400869270, 637 play
columns; NFL 401872922, 583). The columns come from the installed sportsdataverse's own
code, so a newer version than ``uv.lock`` (what a deploy builds with) needs no change here;
a column that is missed anyway falls back to the full frame.
"""

import json
from contextlib import nullcontext

import polars as pl
import pytest

import football_pipeline
import span_box
import span_box_columns
from sportsdataverse.cfb.cfb_opponent_adjust import flag_garbage_time
from tests.test_usage_box_route import GAMES, PROCESSORS

LEAGUES = ("cfb", "nfl")


def _record_widths(game, monkeypatch):
    """The width of every frame a box is built from."""
    build, widths = game.create_box_score, []

    def recorded(plays, *args, **kwargs):
        widths.append(plays.width)
        return build(plays, *args, **kwargs)

    monkeypatch.setattr(game, "create_box_score", recorded)
    return widths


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


@pytest.fixture(scope="module")
def league_boxes(processed):
    """The CFB game's window boxes, as text."""
    return {k: _text(v) for k, v in span_box.all_span_boxes(processed["cfb"]).items()}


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
def test_windows_are_built_from_the_narrow_frame(processed, league, monkeypatch):
    game = processed[league]
    narrow = span_box.window_frame(game, game.plays_frame).width
    widths = _record_widths(game, monkeypatch)
    span_box.all_span_boxes(game)
    span_box.spanned_box(game, "q1")
    assert narrow <= game.plays_frame.width * 0.6
    assert widths and set(widths) == {narrow}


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
    narrow = span_box.window_frame(game, frame, span_box_columns.SITUATIONAL).width
    assert set(widths) == {narrow}  # none fell back
    assert narrow <= frame.width * 0.2
    stats = payload["situationalStatsSpans"]
    assert len(stats) >= 6
    home, away = frame["homeTeamId"][0], frame["awayTeamId"][0]
    for key, block in stats.items():
        wide = build(frame, home, away, window_expr=span_box.parse_span(key)[1])
        assert _text(block) == _text(wide), key


@pytest.mark.parametrize("league", LEAGUES)
def test_the_whole_game_situational_stats_match_from_the_narrow_frame(processed, league, monkeypatch):
    game = processed[league]
    frame = game.plays_frame
    build, widths = football_pipeline.situational_stats.create_situational_stats, []

    def recorded(plays, *args, **kwargs):
        widths.append(plays.width)
        return build(plays, *args, **kwargs)

    monkeypatch.setattr(football_pipeline.situational_stats, "create_situational_stats", recorded)
    payload = {"plays": []}
    football_pipeline.FootballGame(league, GAMES[league], game, payload, lambda stage: nullcontext()).enrich()
    # the whole game, then the windows: every one on the narrow frame
    assert set(widths) == {span_box.window_frame(game, frame, span_box_columns.SITUATIONAL).width}
    wide = build(frame, frame["homeTeamId"][0], frame["awayTeamId"][0])
    assert wide and _text(payload["situationalStats"]) == _text(wide)


@pytest.mark.parametrize("league", LEAGUES)
def test_a_missed_column_keeps_the_whole_game_situational_stats(processed, league, monkeypatch):
    """The builder answers a missing required column with None, not an error: that tries the full frame too."""
    game, read = processed[league], span_box.columns_read
    frame = game.plays_frame
    monkeypatch.setattr(
        span_box, "columns_read", lambda cls, cols, builders: [c for c in read(cls, cols, builders) if c != "EPA"]
    )
    build, home, away = football_pipeline.situational_stats.create_situational_stats, frame["homeTeamId"][0], frame["awayTeamId"][0]
    assert build(span_box.window_frame(game, frame, span_box_columns.SITUATIONAL), home, away) is None
    payload = {"plays": []}
    football_pipeline.FootballGame(league, GAMES[league], game, payload, lambda stage: nullcontext()).enrich()
    assert _text(payload["situationalStats"]) == _text(build(frame, home, away))


def test_the_situational_columns_are_a_subset_of_the_shared_ones(processed):
    """The situational columns are a subset of the columns both builders read."""
    game = processed["cfb"]
    both = span_box.window_frame(game, game.plays_frame).columns
    only = span_box.window_frame(game, game.plays_frame, span_box_columns.SITUATIONAL).columns
    assert set(only) < set(both)


@pytest.mark.parametrize("missed", ["EPA", "pass", "period"])
def test_a_missed_column_costs_time_not_a_window(processed, league_boxes, missed, monkeypatch):
    game, expected = processed["cfb"], league_boxes
    read = span_box.columns_read
    monkeypatch.setattr(
        span_box, "columns_read", lambda cls, cols, builders: [c for c in read(cls, cols, builders) if c != missed]
    )
    boxes = span_box.all_span_boxes(game)
    assert {k: _text(v) for k, v in boxes.items()} == expected


def test_unreadable_source_uses_the_full_frame(processed, monkeypatch):
    def unreadable(cls, columns, builders):
        raise OSError("could not get source code")

    monkeypatch.setattr(span_box, "columns_read", unreadable)
    game = processed["cfb"]
    assert span_box.window_frame(game, game.plays_frame) is game.plays_frame


def test_a_failure_on_the_full_frame_is_raised():
    frame = pl.DataFrame({"a": [1], "b": [2]})
    calls = []

    def broken(plays):
        calls.append(plays.width)
        raise ValueError("bad window")

    with pytest.raises(ValueError, match="bad window"):
        span_box.build_window(broken, frame.select("a"), frame)
    with pytest.raises(ValueError, match="bad window"):
        span_box.build_window(broken, frame, frame)
    assert calls == [1, 2, 2]  # no second try when the frame was already full


def test_a_class_the_window_code_uses_counts_with_all_its_methods():
    """A call on another object can't be traced to its method, so every column its class names counts."""

    class Helper:
        def total(self, plays):
            return plays["helper_only_column"]

        @property
        def label(self):
            return "helper_label_column"

    Helper.__module__ = "sportsdataverse.helper"
    methods = span_box_columns._methods(Helper)
    assert Helper.total in methods and Helper.label.fget in methods
    assert span_box_columns._methods(Helper()) == methods
    assert span_box_columns._methods(pl.DataFrame) == []
