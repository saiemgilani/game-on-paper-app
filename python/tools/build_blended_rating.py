"""Build the saved copies behind /mbb/players/rating and /wbb/players/rating (astro/src/static/<league>-blended-rating.json, ACC-2026-0497).

The ratings are sportsdataverse-py's `tools/models/cbb_blended_rating` season tables (`run.py rate`), one parquet a season. They key players and teams by
stats.ncaa.org season ids, so ESPN's ids (the site's player and team pages) come from the player aliases: `load_mbb_player_aliases()` or
`load_wbb_player_aliases()` saved as parquet.
Only players with a rating (at least 1,000 possessions) are kept. The ratings are not published anywhere else.

    uv run python tools/build_blended_rating.py <ratings dir> <player aliases parquet> <NCAA schedule parquet dir> --league mens --seasons 2026 2027 \
        --out ../astro/src/static/mbb-blended-rating.json
"""

import argparse
import json
from pathlib import Path

import polars as pl

CLASSES = {"Fr.": "fr", "So.": "so", "Jr.": "jr", "Sr.": "sr"}
COLUMNS = ["id", "name", "team", "class", "minutes", "offense", "defense", "rating"]


def season_rows(ratings: pl.DataFrame, aliases: pl.DataFrame, season: int) -> pl.DataFrame:
    """The season's rated players with their ESPN player and team ids, best first.

    Args:
        ratings: One season of the rating table.
        aliases: The player aliases, every source and season.
        season: The season's ending year.

    Returns:
        pl.DataFrame: One row per rated player, in `COLUMNS` order.

    Raises:
        ValueError: A rated player's team has no ESPN id, or one ESPN player would get two rows.
    """
    ids = (
        aliases.filter((pl.col("source") == "ncaa") & (pl.col("valid_from") == season))
        .select(player_id="source_player_id", source_team="source_team_id", id=pl.col("athlete_id").cast(pl.Int64), espn_team=pl.col("team_id").cast(pl.Int64))
        .unique()
    )
    teams = ids.select(team_id="source_team", team_espn="espn_team").drop_nulls().unique()
    rated = (
        ratings.filter("has_rating")
        .join(ids.select("player_id", "id").drop_nulls().unique(), on="player_id", how="left")
        .join(teams, on="team_id", how="left")
    )
    if rated["team_espn"].null_count():
        raise ValueError(f"{season}: teams with no ESPN id: {rated.filter(pl.col('team_espn').is_null())['team'].unique().to_list()}")
    if rated.height != ratings["has_rating"].sum() or rated["id"].drop_nulls().is_duplicated().any():
        raise ValueError(f"{season}: a player or team id is matched twice")
    return rated.sort("rating", "player_id", descending=[True, False]).select(
        "id",
        name="player",
        team="team_espn",
        **{"class": pl.col("class").replace_strict(CLASSES, default=None)},
        minutes=pl.col("minutes").round(0).cast(pl.Int64),
        offense=pl.col("offense").round(2),
        defense=pl.col("defense").round(2),
        rating=pl.col("rating").round(2),
    )


def main() -> None:
    """Write the JSON."""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ratings", type=Path)
    ap.add_argument("aliases", type=Path)
    ap.add_argument("schedules", type=Path)
    ap.add_argument("--league", choices=("mens", "womens"), required=True)
    ap.add_argument("--seasons", type=int, nargs="+", required=True)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    aliases = pl.read_parquet(args.aliases)
    out: dict[str, object] = {"columns": COLUMNS, "seasons": {}}
    for season in args.seasons:
        rows = season_rows(pl.read_parquet(args.ratings / f"blended_rating_{args.league}_{season}.parquet"), aliases, season)
        played = pl.read_parquet(next(args.schedules.glob(f"schedule_{season}*.parquet"))).filter(pl.col("home_score").is_not_null())
        through = played["game_date"].str.to_date("%m/%d/%Y").max()
        out["seasons"][str(season)] = {"through": str(through), "rows": [list(r) for r in rows.iter_rows()]}
        print(f"{season}: {rows.height} players through {through}, {rows['id'].null_count()} with no ESPN id")
    args.out.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")).replace("],[", "],\n[") + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
