"""Build the saved copies behind /nba/teams/timeouts (astro/src/static/nba-timeout-habits-{teams,coaches}.json, ACC-2026-0538).

The rows are the public `nba_timeout_habits` release of sportsdataverse-data, one per team and one per coach and team a season (END years),
regular season, first four quarters. The release is rebuilt once a year. Coach names and dates come from Wikipedia, so the coach file is
shared under CC BY-SA 4.0, as its `license` says; the page credits both.

    base=https://github.com/sportsdataverse/sportsdataverse-data/releases/download/nba_timeout_habits
    curl -LO $base/nba_timeout_habits_team.csv -LO $base/nba_timeout_habits_coach.csv
    uv run python tools/build_nba_timeout_habits.py nba_timeout_habits_team.csv nba_timeout_habits_coach.csv --out ../astro/src/static
"""

import argparse
import json
from pathlib import Path

import polars as pl

#: the page's number for each release column
HABITS = {
    "perGame": pl.col("timeouts_per_game").round(2),
    "first": pl.col("first_timeout_minutes").round(2),
    "early": pl.col("early_timeout_share").round(3),
    "down5": pl.col("timeout_share_down_5").round(3),
    "run": pl.col("run_against_at_timeout").round(2),
    "left": pl.col("left_at_3_min").round(2),
    "short": pl.col("under_2_left_at_3_min_share").round(3),
}
#: `interim` is 1 for a known stand-in; the release can't say for about one coach in nine, who stay 0
WHO = {
    "teams": {"team": pl.col("team_id"), "tricode": pl.col("team_abbreviation")},
    "coaches": {
        "name": pl.col("coach_name"),
        "interim": pl.col("is_interim").fill_null(False).cast(pl.Int8),
        "team": pl.col("team_id"),
        "tricode": pl.col("team_abbreviation"),
    },
}
LICENSES = {
    "teams": "CC BY 4.0, https://creativecommons.org/licenses/by/4.0/",
    "coaches": "CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/. Coach names and dates come from Wikipedia.",
}


def saved(table: pl.DataFrame, kind: str) -> dict:
    """The file for one table: its column names once, then each season's rows."""
    columns = {**WHO[kind], "games": pl.col("games"), **HABITS}
    rows = table.sort(
        "season", "team_id", "games", descending=[False, False, True]
    ).select("season", **columns)
    seasons = {
        str(season): [
            list(r)
            for r in rows.filter(pl.col("season") == season).drop("season").iter_rows()
        ]
        for season in rows["season"].unique().sort()
    }
    return {
        "source": "https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/nba_timeout_habits",
        "license": LICENSES[kind],
        "columns": list(columns),
        "seasons": seasons,
    }


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument("teams", type=Path)
    ap.add_argument("coaches", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    texts = {}
    for kind, path in (("teams", args.teams), ("coaches", args.coaches)):
        # the last columns are empty for the first 20 seasons, so a short look types them as text
        file = saved(pl.read_csv(path, infer_schema_length=None), kind)
        texts[kind] = json.dumps(
            file, ensure_ascii=False, separators=(",", ":")
        ).replace("],[", "],\n[")
    # both are built before either is replaced, so a bad table leaves the pair as it was
    for kind, text in texts.items():
        (args.out / f"nba-timeout-habits-{kind}.json").write_text(
            text + "\n", encoding="utf-8", newline="\n"
        )


if __name__ == "__main__":
    main()
