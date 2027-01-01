"""Build the saved copy behind "Most needed" on the men's college team page (astro/src/static/mbb-most-needed.json, ACC-2026-0724).

The losses are sportsdataverse-py's `tools/models/mbb_team_insights/needed.py`, one parquet a season. They key players by stats.ncaa.org season id,
so ESPN's ids (the site's player pages) come from `load_mbb_player_aliases()` saved as parquet; the teams already carry ESPN's.
Each team keeps the `SHOWN` players it would miss most, and only those it would be worse without. The losses are not published anywhere else.

    uv run python tools/build_most_needed.py <most_needed dir> <player aliases parquet> --seasons 2026 2027 --out ../astro/src/static/mbb-most-needed.json
"""

import argparse
import json
from pathlib import Path

import polars as pl

COLUMNS = ["id", "name", "mpg", "games", "better", "per100", "points"]
SHOWN = 5
#: The tested forecast is this times his share of the minutes times how much better he is than his teammates.
MULTIPLIER = 0.7519


def season_teams(needed: pl.DataFrame, aliases: pl.DataFrame, season: int) -> dict[str, dict[str, object]]:
    """The season's teams by ESPN id, each with its games and its most needed players, most needed first.

    Args:
        needed: One season written by `needed.py`.
        aliases: The player aliases, every source and season.
        season: The season's ending year.

    Returns:
        dict: ESPN team id to `games` and `rows` in `COLUMNS` order.

    Raises:
        ValueError: A player's id is matched twice, or a shown player has no name.
    """
    ids = (
        aliases.filter((pl.col("source") == "ncaa") & (pl.col("valid_from") == season))
        .select(player_id="source_player_id", id=pl.col("athlete_id").cast(pl.Int64))
        .drop_nulls()
        .unique()
    )
    rows = needed.join(ids, on="player_id", how="left")
    if rows.height != needed.height or rows["id"].drop_nulls().is_duplicated().any():
        raise ValueError(f"{season}: a player id is matched twice")
    rows = (
        rows.with_columns(better=pl.col("per_100") / (MULTIPLIER * pl.col("mpg") / 40))
        .filter(pl.col("points").round(1) > 0)
        .sort("espn_team_id", "points", "person_id", descending=[False, True, False])
        .group_by("espn_team_id", maintain_order=True)
        .head(SHOWN)
    )
    if rows["player"].null_count():
        raise ValueError(f"{season}: no name for {rows.filter(pl.col('player').is_null())['person_id'].to_list()}")
    shown = rows.select(
        pl.col("espn_team_id").cast(pl.Int64),
        "team_games",
        "id",
        name="player",
        mpg=pl.col("mpg").round(1),
        games="games",
        better=pl.col("better").round(1),
        per100=pl.col("per_100").round(2),
        points=pl.col("points").round(1),
    )
    return {
        str(team): {"games": group["team_games"][0], "rows": [list(r) for r in group.select(COLUMNS).iter_rows()]}
        for (team,), group in shown.group_by(["espn_team_id"], maintain_order=True)
    }


def main() -> None:
    """Write the JSON."""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("needed", type=Path)
    ap.add_argument("aliases", type=Path)
    ap.add_argument("--seasons", type=int, nargs="+", required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    aliases = pl.read_parquet(args.aliases)
    seasons: dict[str, object] = {}
    for season in args.seasons:
        needed = pl.read_parquet(args.needed / f"most_needed_{season}.parquet")
        teams = season_teams(needed, aliases, season)
        seasons[str(season)] = {"through": str(needed["through"].max()), "teams": teams}
        print(f"{season}: {len(teams)} teams of {needed['espn_team_id'].n_unique()} through {needed['through'].max()}")
    text = json.dumps({"columns": COLUMNS, "seasons": seasons}, ensure_ascii=False, separators=(",", ":"))
    args.out.write_text(text.replace("]]},", "]]},\n") + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
