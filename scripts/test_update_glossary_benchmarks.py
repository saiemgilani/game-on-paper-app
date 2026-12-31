"""Checks for update_glossary_benchmarks.py: `uv run --with pytest --with 'polars<2' --with requests pytest scripts/test_update_glossary_benchmarks.py`. No network."""

import datetime as dt
import importlib.util
import json
import pathlib

import polars as pl
import pytest

HERE = pathlib.Path(__file__)
spec = importlib.util.spec_from_file_location("benchmarks", HERE.with_name("update_glossary_benchmarks.py"))
gb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gb)

COMMITTED = json.loads((HERE.parents[1] / "astro/src/static/glossary-benchmarks.json").read_text())


def frame(n=32, season=2025, **over):
    cols = {m: [i / 100 for i in range(n)] for m in gb.METRICS}
    return pl.DataFrame({"season": [season] * n, "pos_team": [f"T{i}" for i in range(n)], **cols, **over})


def test_a_row_runs_from_bad_to_good():
    out = gb.reduce(frame(), "nfl", 2025)
    assert out["EPAplay_off"] == [0.031, 0.155, 0.279]
    assert out["EPAplay_def"] == [0.279, 0.155, 0.031]  # a defense wants the low number
    assert out["havoc_def"][0] < out["havoc_def"][2] and out["havoc_off"][0] > out["havoc_off"][2]


def test_a_bad_table_fails_instead_of_writing_numbers():
    with pytest.raises(ValueError, match="teams"):
        gb.reduce(frame(31), "nfl", 2025)
    with pytest.raises(ValueError, match="teams"):
        gb.reduce(frame(pos_team=["T0"] * 32), "nfl", 2025)
    with pytest.raises(ValueError, match="not all"):
        gb.reduce(frame(season=2024), "nfl", 2025)
    with pytest.raises(ValueError, match="success_off has gaps"):
        gb.reduce(frame(success_off=[None] + [0.4] * 31), "nfl", 2025)


def test_a_season_still_being_played_is_refused():
    with pytest.raises(ValueError, match="not over"):
        gb.build(2026, None, dt.date(2026, 12, 31))
    assert gb.season_is_over(2025, dt.date(2026, 2, 15))


def test_both_sources_go_through_one_reducer():
    def read(kind):
        return lambda league, season: (frame(136 if league == "cfb" else 32), {"from": kind})

    release, api = (gb.build(2025, read(k), dt.date(2026, 12, 31)) for k in ("release", "api"))
    for league in gb.FILES:
        assert release["leagues"][league]["metrics"] == api["leagues"][league]["metrics"]
        assert api["leagues"][league]["source"] == {"from": "api"}


def test_the_committed_file_is_this_scripts_shape():
    assert COMMITTED["percentiles"] == [10, 50, 90]
    for league, got in COMMITTED["leagues"].items():
        assert got["teams"] >= gb.MIN_TEAMS[league]
        assert got["source"]["file"] and got["source"]["updated"]
        assert list(got["metrics"]) == list(gb.METRICS)
        for metric, (bad, _, good) in got["metrics"].items():
            assert (good > bad) == gb.METRICS[metric], metric
