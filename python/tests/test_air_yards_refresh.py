"""Offline coverage for reprocessing an old final without network or saved games."""

from types import SimpleNamespace
from unittest.mock import Mock

import nfl_air_yards as air
import polars as pl
import pytest


def final(monkeypatch, matched, year=2006):
    frame = pl.DataFrame(
        {"id": list(range(10)), **{name: [17] * 10 for name in air.VALUES}}
    )
    processor = SimpleNamespace(
        plays_frame=frame,
        create_box_score=Mock(
            side_effect=lambda plays: {"count": plays["air_yards"].count()}
        ),
    )
    payload = {
        "header": {
            "season": {"year": year, "type": 2},
            "competitions": [{"status": {"type": {"completed": True}}}],
        },
        "plays": frame.to_dicts(),
    }
    # Include another game's play with the same ID to detect a missing game filter.
    season = pl.DataFrame(
        {
            "id": list(range(matched)) + list(range(10, 20 - matched)) + [0],
            "game_id": [1] * 10 + [2],
            "air_yards": [0, -3] + [5] * 8 + [99],
            "air_yardsToEndzone": [20] * 11,
            "yards_after_catch": [2] * 11,
        }
    )
    monkeypatch.setattr(air, "season_throws", Mock(return_value=season))
    return processor, payload


def test_exact_threshold_charted_and_uncharted(monkeypatch):
    processor, payload = final(monkeypatch, 9)
    assert air.apply(processor, payload, 1, now=1) == air.NFL
    assert payload["advBoxScore"] == {"count": 9}
    assert payload["plays"] == processor.plays_frame.to_dicts()
    assert [p["air_yards"] for p in payload["plays"]] == [0, -3] + [5] * 7 + [None]
    assert payload["plays"][-1]["yards_after_catch"] == 17


@pytest.mark.parametrize("case", ["short", "unavailable", "box", "before"])
def test_no_partial_overwrite(monkeypatch, case):
    processor, payload = final(
        monkeypatch, 8 if case == "short" else 10, 2005 if case == "before" else 2006
    )
    if case == "unavailable":
        monkeypatch.setattr(air, "season_throws", Mock(return_value=None))
    if case == "box":
        processor.create_box_score.side_effect = ValueError("invented failure")
    previous = processor.plays_frame
    expected = {"unavailable": air.WAITING, "before": None}.get(case, air.ESPN)
    assert air.apply(processor, payload, 1, now=1) == expected
    if case == "before":
        air.season_throws.assert_not_called()
    assert processor.plays_frame is previous
    assert payload["plays"] == previous.to_dicts()
    assert "advBoxScore" not in payload
