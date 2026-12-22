"""Pinned 2026 CFB replay covering the Indiana pick-six and every more negative value."""

from pathlib import Path

import polars as pl
import pytest

from tools.football_extremes import compare_plays, extremes, read_plays

IU = 401874295199
PLAYS = pl.read_json(Path(__file__).parent / "fixtures/cfb_extreme_plays.json")


def test_indiana_pick_six_competition_ranks(tmp_path):
    PLAYS.write_parquet(tmp_path / "plays.parquet")
    plays = read_plays(tmp_path)
    result = extremes(plays, IU)
    assert result["wpa"]["rank"] == 37
    assert result["wpa"]["id"] == 401856695805
    assert result["wpa"]["target"] == pytest.approx(-0.32362350821495056)
    assert result["EPA"]["rank"] == 7
    assert result["EPA"]["id"] == 401856749612
    assert result["EPA"]["target"] == pytest.approx(-11.74246597290039)
    assert compare_plays(PLAYS, plays.reverse())["passed"]


def test_join_checks_every_play_even_when_the_worst_values_stay_the_same():
    overtime = pl.col("id") == PLAYS.filter(pl.col("period") > 4)["id"][0]
    without_ot = PLAYS.filter(~overtime)
    result = compare_plays(PLAYS, without_ot)
    assert not result["passed"] and result["removed"] == 1
    assert compare_plays(without_ot, PLAYS)["added"] == 1
    adjusted = PLAYS.with_columns(
        pl.when(overtime).then(pl.col("EPA") + 0.01).otherwise(pl.col("EPA")).alias("EPA")
    )
    result = compare_plays(PLAYS, adjusted)
    assert not result["passed"] and result["changes"]["EPA"] == 1


def test_duplicate_missing_and_inconsistent_plays_fail_closed():
    with pytest.raises(ValueError, match="duplicate"):
        extremes(pl.concat([PLAYS, PLAYS.head(1)]))
    with pytest.raises(ValueError, match="target"):
        extremes(PLAYS.filter(pl.col("id") != IU), IU)
    with pytest.raises(ValueError, match="incomplete"):
        extremes(PLAYS.with_columns(pl.lit(None).alias("wpa")))
    with pytest.raises(ValueError, match="non-finite"):
        extremes(PLAYS.with_columns(pl.lit(float("nan")).alias("EPA")))
    with pytest.raises(ValueError, match="perspective"):
        extremes(PLAYS.with_columns((1 - pl.col("home_wp_after")).alias("home_wp_after")))
    with pytest.raises(ValueError, match="probability change"):
        extremes(PLAYS.with_columns((-pl.col("wpa")).alias("wpa")))
