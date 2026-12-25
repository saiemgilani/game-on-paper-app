"""League averages for the NFL team page's Play Tendencies panel, one row per finished regular season from 2006.

Every rate is a count of plays over a count of plays, pooled over the whole league, so offense and defense share one
average. The site counts a team the same way (src/utils/playTendencies.ts); keep the two in step:
  play              a dropback or a designed run that counted: `pass` or `rush` is 1, no two-point try, not a `no_play`
  dropback          a play with `qb_dropback` 1 (sacks and scrambles included)
  called_pass       dropbacks / plays
  no_huddle         `no_huddle` 1 / plays
  downfield         throws of 10+ air yards / throws with air yards (sacks and scrambles are not throws)
  motion            FTN `is_motion` / charted plays
  play_action_early FTN `is_play_action` / charted dropbacks on first and second down
  blitz             five or more FTN `n_pass_rushers` / charted dropbacks with a rusher count
FTN's charting starts in 2022, so the last three are null before it.

Data: nflverse play-by-play, and FTN Data via nflverse (CC BY-SA 4.0).

Run (from python/): uv run python tools/build_nfl_play_tendencies.py [--last SEASON] [--cache DIR]
Writes ../astro/src/static/nfl-play-tendencies.json. Run it once a year, after the regular season ends.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import urllib.request
from pathlib import Path

import polars as pl

RELEASES = "https://github.com/nflverse/nflverse-data/releases/download"
OUT = Path(__file__).resolve().parents[2] / "astro/src/static/nfl-play-tendencies.json"
FIRST = 2006
FIRST_CHARTED = 2022
PBP_COLUMNS = [
    "game_id", "play_id", "season_type", "down", "pass", "rush", "qb_dropback", "qb_spike", "pass_attempt", "sack",
    "two_point_attempt", "play_type", "no_huddle", "air_yards",
]  # fmt: skip
FTN_COLUMNS = ["nflverse_game_id", "nflverse_play_id", "is_motion", "is_play_action", "n_pass_rushers"]


def write_whole(path: Path, data: bytes) -> None:
    """Write beside `path`, then rename over it: a stopped run leaves no cut-off file for the next one to trust."""
    part = path.with_name(path.name + ".part")
    part.write_bytes(data)
    part.replace(path)


def read(cache: Path, tag: str, name: str, columns: list[str], inputs: dict[str, str]) -> pl.DataFrame:
    path = cache / name
    if not path.exists():
        cache.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(f"{RELEASES}/{tag}/{name}", timeout=120) as r:  # noqa: S310 (a fixed https host)
            write_whole(path, r.read())
    inputs[name] = hashlib.sha256(path.read_bytes()).hexdigest()
    return pl.read_parquet(path, columns=columns)


def rate(hit: pl.Expr, of: pl.Expr) -> pl.Expr:
    """The share of the `of` plays that are a `hit`; null with no such play."""
    return (hit & of).fill_null(False).sum() / pl.when(of.fill_null(False).sum() > 0).then(of.fill_null(False).sum())


def season_rates(pbp: pl.DataFrame, ftn: pl.DataFrame | None) -> dict[str, float | int | None]:
    plays = pbp.filter(
        (pl.col("season_type") == "REG")
        & ((pl.col("pass") == 1) | (pl.col("rush") == 1))
        & (pl.col("two_point_attempt").fill_null(0) != 1)
        & (pl.col("play_type").fill_null("") != "no_play")
    )
    if ftn is None:
        plays = plays.with_columns(
            is_motion=pl.lit(None, pl.Boolean), is_play_action=pl.lit(None, pl.Boolean), n_pass_rushers=pl.lit(None, pl.Int32)
        )
    else:
        charted = ftn.with_columns(pl.col("nflverse_play_id").cast(pl.Float64)).unique(["nflverse_game_id", "nflverse_play_id"])
        plays = plays.with_columns(pl.col("play_id").cast(pl.Float64)).join(
            charted, left_on=["game_id", "play_id"], right_on=["nflverse_game_id", "nflverse_play_id"], how="left"
        )
    dropback = (pl.col("qb_dropback") == 1) & (pl.col("qb_spike").fill_null(0) != 1)
    throw = (pl.col("pass_attempt") == 1) & (pl.col("sack").fill_null(0) != 1) & (pl.col("qb_spike").fill_null(0) != 1)
    row = plays.select(
        plays=pl.len(),
        called_pass=dropback.fill_null(False).sum() / pl.len(),
        no_huddle=(pl.col("no_huddle") == 1).fill_null(False).sum() / pl.len(),
        downfield=rate(pl.col("air_yards") >= 10, throw & pl.col("air_yards").is_not_null()),
        motion=rate(pl.col("is_motion"), pl.col("is_motion").is_not_null()),
        play_action_early=rate(
            pl.col("is_play_action"), dropback & (pl.col("down") <= 2) & pl.col("is_play_action").is_not_null()
        ),
        blitz=rate(pl.col("n_pass_rushers") >= 5, dropback & (pl.col("n_pass_rushers") > 0)),
    ).row(0, named=True)
    return {k: round(v, 6) if isinstance(v, float) else v for k, v in row.items()}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--last", type=int, default=2025, help="the last finished regular season")
    parser.add_argument("--cache", type=Path, default=Path.home() / ".cache/nfl-play-tendencies")
    args = parser.parse_args()
    inputs: dict[str, str] = {}
    seasons = {}
    for y in range(FIRST, args.last + 1):
        pbp = read(args.cache, "pbp", f"play_by_play_{y}.parquet", PBP_COLUMNS, inputs)
        ftn = read(args.cache, "ftn_charting", f"ftn_charting_{y}.parquet", FTN_COLUMNS, inputs) if y >= FIRST_CHARTED else None
        seasons[str(y)] = season_rates(pbp, ftn)
        print(y, seasons[str(y)])
    out = {"source": "nflverse play-by-play; FTN Data via nflverse (CC BY-SA 4.0)", "inputs": inputs, "seasons": seasons}
    write_whole(OUT, (json.dumps(out, indent=2) + "\n").encode())


if __name__ == "__main__":
    main()
