"""Build the career chart's normal value at each age: NBA ratings by age (astro/src/static/nba-age-norms.json).

    uv run --with polars python tools/build_nba_age_norms.py --last 2026 --out ../astro/src/static

`--last` is the END year of the newest finished season. Everything is read from the public sportsdataverse-data releases
`nba_stats_player_season_stats` (age, games, minutes) and `nba_player_impact` (the ratings), regular seasons only, 1996-97 on. About a
minute; rerun it once a season is over. `--cache` keeps the downloaded files.

For each rating and age: how many player-seasons of FLOOR minutes or more, and their lower quartile, median and upper quartile. An age
with fewer than LEAST of them is left out, so the page shows nothing there. The age is the one stats.nba.com lists for the season, the
same column the page plots a player by.
"""

import argparse
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import polars as pl

BASE = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
#: END year of the first season with ratings
FIRST = 1997
#: minutes in a season, utils/careerChart.ts CAREER_FLOOR: the seasons the page draws
FLOOR = 250
#: player-seasons an age needs: a quartile of fewer moves with one or two players
LEAST = 40
#: the page's stat key and the release's column (utils/playerTable.ts)
RATINGS = {"bpm": "bpm", "obpm": "obpm", "dbpm": "dbpm", "rapm": "reml_rapm", "war": "war"}


def fetch(path: str, cache: Path) -> pl.DataFrame:
    file = cache / path.split("/")[1]
    if not file.exists():
        cache.mkdir(parents=True, exist_ok=True)
        urllib.request.urlretrieve(f"{BASE}/{path}", file)  # noqa: S310
    return pl.read_parquet(file)


def season(end: int, cache: Path) -> pl.DataFrame:
    """One regular season: a row a player with his age, total minutes and ratings."""
    played = (
        fetch(f"nba_stats_player_season_stats/player_season_stats_{end}.parquet", cache)
        .filter(
            (pl.col("season_type") == "regular-season")
            & (pl.col("measure_type") == "advanced")
            & (pl.col("per_mode") == "pergame")
        )
        .select(
            pl.col("player_id").cast(pl.Int64),
            pl.col("age").cast(pl.Int64),
            (pl.col("gp") * pl.col("min")).alias("minutes"),
        )
    )
    if played["player_id"].n_unique() != played.height:
        raise SystemExit(f"{end}: a player has two rows")
    rated = (
        fetch(f"nba_player_impact/nba_player_impact_{end}.parquet", cache)
        .filter(pl.col("season_type").str.to_lowercase().str.contains("regular"))
        .select(pl.col("player_id").cast(pl.Int64), *[pl.col(c).alias(k) for k, c in RATINGS.items()])
    )
    if rated["player_id"].n_unique() != rated.height:
        raise SystemExit(f"{end}: a player has two ratings")
    return played.filter(pl.col("minutes") >= FLOOR).join(rated, on="player_id", how="left").with_columns(pl.lit(end).alias("season"))


def norms(rows: pl.DataFrame, key: str) -> list[list[float]]:
    """[age, player-seasons, lower quartile, median, upper quartile], youngest first."""
    return [
        [age, n, round(low, 2), round(mid, 2), round(high, 2)]
        for age, n, low, mid, high in rows.filter(pl.col(key).is_not_null() & pl.col("age").is_not_null())
        .group_by("age")
        .agg(
            pl.len().alias("n"),
            pl.col(key).quantile(0.25, "linear").alias("low"),
            pl.col(key).median().alias("mid"),
            pl.col(key).quantile(0.75, "linear").alias("high"),
        )
        .sort("age")
        .iter_rows()
        if n >= LEAST
    ]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--last", type=int, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--cache", type=Path, default=Path("/tmp/nba-age-norms"))
    args = parser.parse_args()
    with ThreadPoolExecutor(6) as pool:
        rows = pl.concat(pool.map(lambda y: season(y, args.cache), range(FIRST, args.last + 1)))
    for key in RATINGS:
        missing = rows[key].null_count() / rows.height
        print(f"{key}: {rows.height} player-seasons, {missing:.1%} without a rating")
        if missing > 0.02:
            raise SystemExit(f"{key}: too many seasons have no rating")
    ages = rows.group_by("age").len().sort("age")
    print("player-seasons by age:", dict(ages.iter_rows()))
    out = {"first": FIRST, "last": args.last, "floor": FLOOR, "least": LEAST, "stats": {key: norms(rows, key) for key in RATINGS}}
    (args.out / "nba-age-norms.json").write_text(json.dumps(out, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
