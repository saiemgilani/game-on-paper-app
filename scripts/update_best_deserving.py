# /// script
# requires-python = ">=3.11"
# dependencies = [
#     "sportsdataverse @ git+https://github.com/sportsdataverse/sportsdataverse-py@main",
# ]
# ///
"""Build astro/src/static/cfb_best_deserving.json: the playoff page's Best x Most Deserving board ('cfb-best-deserving').

For each FBS team, from sportsdataverse-py's `cfb_resume` over every game completed before the as-of day:
- best: `capped_margin_net_fbs`, points per game against an average FBS team on a neutral field (least squares on
  FBS-vs-FBS margins capped at 28);
- deserving: `wins_above_bubble`, wins minus the expected wins of the season's 12th-best FBS team on the same schedule.
Plus the record over the same games. Needs sportsdataverse-py with #1452 (the bubble priced with the games-played slope).

Run from the repo root:  uv run scripts/update_best_deserving.py [--season 2026] [--as-of YYYY-MM-DD]
Days are UTC calendar days of `start_date`, the cutoff `cfb_ratings` uses: a 7:30 pm ET kickoff on Dec 5 is Dec 6.
The default as-of, the day after the last completed game's UTC day, takes every completed game. Re-run after the
conference title games and before selection day, then commit the file.
"""

import argparse
import datetime
import json
from pathlib import Path

import polars as pl
from sportsdataverse.cfb.cfb_loaders import load_cfb_schedule
from sportsdataverse.cfb.cfb_resume import cfb_resume

OUT = (
    Path(__file__).resolve().parents[1]
    / "astro"
    / "src"
    / "static"
    / "cfb_best_deserving.json"
)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--season", type=int, default=datetime.date.today().year)
    ap.add_argument("--as-of", type=datetime.date.fromisoformat, default=None)
    args = ap.parse_args()

    sch = load_cfb_schedule(seasons=[args.season]).with_columns(
        pl.col("home_id").cast(pl.Utf8),
        pl.col("away_id").cast(pl.Utf8),
        day=pl.col("start_date").str.slice(0, 10).str.to_date(),
    )
    done = sch.filter(
        pl.col("home_points").is_not_null() & pl.col("away_points").is_not_null()
    )
    if done.height == 0:
        raise SystemExit(f"no completed {args.season} games yet")
    as_of = args.as_of or done["day"].max() + datetime.timedelta(days=1)
    done = done.filter(pl.col("day") < as_of)

    res = cfb_resume(args.season, as_of_date=as_of).filter(
        pl.col("capped_margin_net_fbs").is_finite()
        & pl.col("wins_above_bubble").is_finite()
    )
    sides = [
        done.select(
            team_id=f"{me}_id", won=pl.col(f"{me}_points") > pl.col(f"{them}_points")
        )
        for me, them in (("home", "away"), ("away", "home"))
    ]
    rec = (
        pl.concat(sides)
        .group_by("team_id")
        .agg(wins=pl.col("won").sum(), losses=(~pl.col("won")).sum())
    )
    assert res.schema["team_id"] == rec.schema["team_id"] == pl.Utf8
    teams = res.join(rec, on="team_id", how="left").sort(
        "wins_above_bubble", descending=True
    )
    # every rated team played: a null record is an id mismatch, not 0-0
    assert teams["wins"].null_count() == 0, teams.filter(pl.col("wins").is_null())[
        "team_id"
    ].to_list()
    rows = [
        {
            "team_id": r["team_id"],
            "best": round(r["capped_margin_net_fbs"], 2),
            "deserving": round(r["wins_above_bubble"], 2),
            "record": [int(r["wins"]), int(r["losses"])],
        }
        for r in teams.iter_rows(named=True)
    ]
    # one team per line, so a refresh diffs team by team
    body = ",\n  ".join(json.dumps(r) for r in rows)
    OUT.write_text(
        f'{{"season": {args.season}, "as_of": "{as_of.isoformat()}", "teams": [\n  {body}\n]}}\n'
    )
    print(f"wrote {OUT.name}: {len(rows)} FBS teams, games before {as_of}")


if __name__ == "__main__":
    main()
