"""Build the saved copy behind /nba/teams/wall and /wnba/teams/wall: the score margin at the end of every minute of one
finished season (astro/src/static/<league>-season-wall.json).

    uv run --with pyarrow python tools/build_bball_season_wall.py --league nba --season 2026 --out ../astro/src/static

`--season` is the END year. The plays and the schedule are read from the public sportsdataverse-data releases
(espn_<league>_pbp, espn_<league>_schedules), and the margins are sportsdataverse-py's `margin_minutes`, the same rows
sdv-db's <league>.game_margins holds. Once that table is loaded these files can go. It needs a sportsdataverse-py of
January 2, 2027 (#2400) or later: when uv.lock has an older one, add
`--with git+https://github.com/sportsdataverse/sportsdataverse-py`. Under a minute and 2 GB of memory.

Regular season only. The run stops when more than two games in a hundred are missing, or more than two in a hundred end
on another score than the schedule's. The page checks each game again (wallGames in utils/seasonWall.ts): it draws one
whose plays end up to three points off with the same winner, says so, and leaves out the rest.
"""

import argparse
import importlib
import json
import urllib.request
from pathlib import Path

import polars as pl

# by name: the service's locked sportsdataverse can be older than the module
margin_minutes = importlib.import_module(
    "sportsdataverse.nba.nba_margin_minutes"
).margin_minutes

RELEASES = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
#: the columns the page reads, as <league>.game_margins names them
COLUMNS = [
    "game_id",
    "home_team_id",
    "away_team_id",
    "home_score",
    "away_score",
    "home_lead_seconds",
    "away_lead_seconds",
    "margins",
]


def read(folder: Path | None, tag: str, name: str) -> pl.DataFrame:
    if folder:
        return pl.read_parquet(folder / name)
    # whole, not by ranges: GitHub's download host refuses the range polars asks for first
    with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}") as file:
        return pl.read_parquet(file.read())


def main() -> None:
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--league", choices=["nba", "wnba"], required=True)
    args.add_argument("--season", type=int, required=True)
    args.add_argument("--out", type=Path, required=True)
    args.add_argument(
        "--from-folder", type=Path, help="the two release files, already downloaded"
    )
    a = args.parse_args()
    pbp = read(
        a.from_folder, f"espn_{a.league}_pbp", f"play_by_play_{a.season}.parquet"
    )
    schedule = read(
        a.from_folder,
        f"espn_{a.league}_schedules",
        f"{a.league}_schedule_{a.season}.parquet",
    )
    done = schedule.filter(pl.col("season_type") == 2, pl.col("status_type_completed"))
    # ESPN files the All-Star games under the regular season; their teams play one to three games
    sides = pl.concat([done["home_id"], done["away_id"]]).value_counts(name="games")
    teams = sides.filter(pl.col("games") >= 10)["home_id"].to_list()
    done = done.filter(
        pl.col("home_id").is_in(teams), pl.col("away_id").is_in(teams)
    ).select(
        pl.col("game_id").cast(pl.Int64),
        pl.col("home_score").cast(pl.Int64).alias("home_final"),
        pl.col("away_score").cast(pl.Int64).alias("away_final"),
    )
    wall = (
        margin_minutes(pbp, league=a.league, schedule=schedule)
        .join(done, on="game_id")
        .sort("game_id")
    )
    missing = done.join(wall, on="game_id", how="anti").get_column("game_id").to_list()
    off = wall.filter(
        (pl.col("home_score") != pl.col("home_final"))
        | (pl.col("away_score") != pl.col("away_final"))
    )
    print(
        f"{wall.height} of {done.height} games; no plays: {missing}; another final: {off['game_id'].to_list()}"
    )
    if len(missing) > 0.02 * done.height or off.height > 0.02 * done.height:
        raise SystemExit(
            "too many games are missing or end on another score; nothing written"
        )
    path = a.out / f"{a.league}-season-wall.json"
    path.write_text(
        json.dumps(
            {
                "season": a.season,
                "columns": COLUMNS,
                "rows": [list(r) for r in wall.select(COLUMNS).iter_rows()],
            },
            separators=(",", ":"),
        )
        + "\n"
    )
    print(path, path.stat().st_size)


if __name__ == "__main__":
    main()
