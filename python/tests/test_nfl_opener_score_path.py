"""Scoring evidence outside the 28 matched ESPN opener rows."""

from pathlib import Path

import polars as pl
import pytest

from tools.nfl_archive_replay import opener_crosswalk
from tools.nfl_usage import ContractError

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.mark.parametrize(("play", "field", "replacement"), [
    (950, "posteam", "NO"),       # defensive return mislabeled as an offensive touchdown
    (2272, "play_type", "pass"), # the only rushing touchdown
    (981, "play_id", 982),        # same conversion and points, different kick
    (458, "posteam", "IND"),     # a miss leaves the score unchanged
    (1991, "qtr", 2),             # move the first third-quarter snap across halftime
    (2943, "touchdown", 2),       # truthy but not a touchdown flag
    (1975, "play_id", 1976),      # lose a quarter marker without losing any points
])
def test_same_final_does_not_validate_a_changed_scoring_history(play, field, replacement):
    espn = pl.read_parquet(FIXTURES / "nfl_2007_credit.parquet")
    independent = pl.read_parquet(FIXTURES / "nfl_2007_opener.parquet")
    assert opener_crosswalk(espn, independent).height == 178
    changed = independent.with_columns(pl.when(pl.col("play_id") == play).then(pl.lit(replacement))
                                       .otherwise(pl.col(field)).alias(field))
    with pytest.raises(ContractError, match="opener scoring"):
        opener_crosswalk(espn, changed)
