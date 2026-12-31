# /// script
# requires-python = ">=3.13"
# dependencies = [
#     "polars>=1.0,<2.0",
#     "requests",
# ]
# ///
"""Build astro/src/static/glossary-benchmarks.json: what a low, middle and high team season looks like, for the
glossary's term pages ('glossary-term-pages').

One finished season of the team_summaries table, for college football (FBS) and the NFL: the 10th, 50th and 90th
percentile of the team seasons, ordered from bad to good for that side of the ball. Two sources hold the same table and go
through the same reduce():
  release  the public sportsdataverse-data files (the default; no key)
  api      the SportsDataverse Data API, with SDV_AUTH_TOKEN read from the environment here and nowhere else

Run from the repo root, once a season is over:
  uv run scripts/update_glossary_benchmarks.py --season 2025 [--source api]
"""

import argparse
import datetime as dt
import email.utils
import io
import json
import os

import polars as pl
import requests

OUT = "./astro/src/static/glossary-benchmarks.json"
RELEASE = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download"
API = "https://data.sportsdataverse.org/v1"
FILES = {
    "cfb": "espn_cfb_team_summaries/cfb_team_summaries_{season}.parquet",
    "nfl": "nfl_team_summaries/team_summaries_{season}.parquet",
}
# A short file is a failed build, not a small league.
MIN_TEAMS = {"cfb": 125, "nfl": 32}

# column -> True when a higher number is better for the team it describes
METRICS = {
    "EPAgame_off": True,
    "EPAgame_def": False,
    "EPAplay_off": True,
    "EPAplay_def": False,
    "EPAplay_margin": True,
    "adj_off_epa": True,
    "adj_def_epa": False,
    "net_adj_epa": True,
    "success_off": True,
    "success_def": False,
    "explosive_off": True,
    "explosive_def": False,
    "havoc_off": False,  # havoc allowed
    "havoc_def": True,
}


def season_is_over(season: int, today: dt.date) -> bool:
    """The Super Bowl is the last game of either league, by mid-February of the next year."""
    return today >= dt.date(season + 1, 2, 15)


def reduce(rows: pl.DataFrame, league: str, season: int) -> dict[str, list[float]]:
    """Each metric's 10th, 50th and 90th percentile, bad to good."""
    if rows["season"].unique().to_list() != [season]:
        raise ValueError(f"{league}: rows are not all {season}")
    if rows.height < MIN_TEAMS[league] or rows["pos_team"].n_unique() != rows.height:
        raise ValueError(f"{league} {season}: {rows.height} rows, {rows['pos_team'].n_unique()} teams")
    out = {}
    for metric, higher in METRICS.items():
        values = rows[metric].cast(pl.Float64)
        if values.null_count() or values.is_nan().any():
            raise ValueError(f"{league} {season}: {metric} has gaps")
        cuts = [round(values.quantile(q, "linear"), 4) for q in (0.1, 0.5, 0.9)]
        out[metric] = cuts if higher else cuts[::-1]
    return out


def read_release(league: str, season: int) -> tuple[pl.DataFrame, dict]:
    file = FILES[league].format(season=season)
    resp = requests.get(f"{RELEASE}/{file}", timeout=60)
    resp.raise_for_status()
    updated = email.utils.parsedate_to_datetime(resp.headers["Last-Modified"]).date().isoformat()
    rows = pl.read_parquet(io.BytesIO(resp.content), columns=["season", "pos_team", *METRICS])
    return rows, {"from": "release", "file": file, "updated": updated}


def read_api(league: str, season: int) -> tuple[pl.DataFrame, dict]:
    headers = {"Authorization": f"Bearer {os.environ['SDV_AUTH_TOKEN']}"}
    params = {"season": season, "limit": 150, "select": ",".join(["season", "pos_team", *METRICS])}
    resp = requests.get(f"{API}/{league}/team_summaries", params=params, headers=headers, timeout=60)
    resp.raise_for_status()
    body = resp.json()
    if body.get("next"):
        raise ValueError(f"{league} {season}: more than one page of teams")
    meta = requests.get(f"{API}/meta", headers=headers, timeout=60)
    meta.raise_for_status()
    updated = meta.json()["datasets"][f"{league}.team_summaries"][:10]
    return pl.DataFrame(body["data"], infer_schema_length=None), {
        "from": "api",
        "file": f"{league}/team_summaries",
        "updated": updated,
    }


def build(season: int, read, today: dt.date) -> dict:
    if not season_is_over(season, today):
        raise ValueError(f"{season} is not over: its numbers would still move")
    out = {"season": season, "read": today.isoformat(), "percentiles": [10, 50, 90], "leagues": {}}
    for league in FILES:
        rows, source = read(league, season)
        out["leagues"][league] = {
            "teams": rows.height,
            "source": source,
            "metrics": reduce(rows, league, season),
        }
    return out


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--season", type=int, required=True)
    parser.add_argument("--source", choices=["release", "api"], default="release")
    args = parser.parse_args()
    result = build(args.season, read_api if args.source == "api" else read_release, dt.date.today())
    with open(OUT, "w") as f:
        f.write(json.dumps(result, indent=1) + "\n")
    print(f"wrote {OUT}: {args.season} from the {args.source}")
