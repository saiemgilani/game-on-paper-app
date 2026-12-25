"""Write the places behind the college basketball portal map (astro/src/static/mbb-campuses.json).

Every team's home arena comes from SportsDataverse's `game_locations` release and the arena's coordinates from its `venues` release:
`{"<ESPN team id>": [latitude, longitude]}`, to two decimals (about a kilometer). A team keeps its arena from the newest season it has
one in. Run it once a season, after the schedules are out, on the releases' own files:

    R=https://github.com/sportsdataverse/sportsdataverse-data/releases/download
    curl -LO $R/venues/espn_venues.parquet -LO $R/game_locations/mbb_game_locations_2026.parquet -LO $R/game_locations/mbb_game_locations_2027.parquet
    python tools/build_mbb_campuses.py espn_venues.parquet mbb_game_locations_202*.parquet ../astro/src/static/mbb-campuses.json
"""

import argparse
import json
from pathlib import Path

import polars as pl


def campuses(games: list[pl.DataFrame], venues: pl.DataFrame) -> dict[str, list[float]]:
    """Each team's newest home arena that has coordinates, by ESPN team id."""
    arenas = venues.select(pl.col("venue_id").cast(pl.Int64, strict=False).alias("home_venue_id"), "latitude", "longitude").drop_nulls()
    homes = (
        pl.concat([g.select("team_id", "season", "home_venue_id") for g in games])
        .join(arenas, on="home_venue_id")
        .sort("team_id", "season")
        .unique("team_id", keep="last", maintain_order=True)
    )
    return {str(t): [round(lat, 2), round(lon, 2)] for t, lat, lon in homes.select("team_id", "latitude", "longitude").iter_rows()}


def main() -> None:
    """Write the file."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("venues", type=Path)
    parser.add_argument("games", type=Path, nargs="+", help="one mbb_game_locations file per season")
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    out = campuses([pl.read_parquet(g) for g in args.games], pl.read_parquet(args.venues))
    args.out.write_text(json.dumps(out, separators=(",", ":")) + "\n")
    print(f"{len(out)} teams, {args.out.stat().st_size} bytes")


if __name__ == "__main__":
    main()
