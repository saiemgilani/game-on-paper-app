"""How the site's college pregame model does on bowls with ratings frozen before them (SELECTION_DAY_RECORD in astro/src/utils/whatIf.ts).

Each season's rating is the last week of cfb_ratings_weekly, which holds no bowl. Every finished postseason game between two rated
teams counts once (the schedule holds some games twice). The constants are SDV_RATINGS_PREDICTION_CONFIG.cfb in
astro/src/resources/sdv/predictions.ts; nothing is fitted here.

Run (from python/), after downloading cfb_ratings_weekly_*.parquet and cfb_schedules_*.parquet into one directory:
    uv run python tools/check_selection_day_model.py --dir <dir> --end 2026
"""

from __future__ import annotations

import argparse
from math import erf, sqrt
from pathlib import Path

import polars as pl

SCALE, HOME, SD = 40.3653, 2.7625, 17.1504


def chance(home: float, away: float, neutral: bool) -> float:
    margin = SCALE * (home - away) + (0.0 if neutral else HOME)
    return 0.5 * (1 + erf(margin / SD / sqrt(2)))


def season_games(directory: Path, season: int) -> list[tuple[int, float, float]]:
    weekly = pl.read_parquet(directory / f"cfb_ratings_weekly_{season}.parquet")
    last = weekly.filter(pl.col("through_week") == weekly["through_week"].max())
    rating = dict(zip(last["team_id"].cast(pl.Int64), last["adj_net"]))
    games = pl.read_parquet(directory / f"cfb_schedules_{season}.parquet").filter(
        (pl.col("season_type_id") == 3) & pl.col("completed") & (pl.col("home_points") != pl.col("away_points"))
    )
    out, seen = [], set()
    for g in games.iter_rows(named=True):
        home, away = int(g["home_id"]), int(g["away_id"])
        key = (min(home, away), max(home, away), g["home_points"] + g["away_points"])
        if key in seen or home not in rating or away not in rating:
            continue
        seen.add(key)
        p = chance(rating[home], rating[away], bool(g["neutral_site"]))
        out.append((season, p, float(g["home_points"] > g["away_points"])))
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dir", type=Path, required=True)
    parser.add_argument("--start", type=int, default=2004)
    parser.add_argument("--end", type=int, required=True)
    args = parser.parse_args()
    rows = [g for season in range(args.start, args.end + 1) for g in season_games(args.dir, season)]
    frame = pl.DataFrame(rows, schema=["season", "p", "won"], orient="row").with_columns(
        favorite=pl.max_horizontal("p", 1 - pl.col("p")), right=(pl.col("p") > 0.5) == (pl.col("won") > 0.5)
    )
    brier = ((frame["p"] - frame["won"]) ** 2).mean()
    print(f"{frame.height} games: favorites given {frame['favorite'].mean():.3f}, won {frame['right'].mean():.3f}, Brier {brier:.4f}")


if __name__ == "__main__":
    main()
