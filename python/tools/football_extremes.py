"""Audit a completed football cut against another cut, using the starting offense's perspective."""

import argparse
import json
from pathlib import Path

import polars as pl

KEY = ["game_id", "id"]
FIELDS = [
    *KEY, "period", "type.text", "homeTeamId", "awayTeamId", "start.pos_team.id",
    "home_wp_before", "home_wp_after", "wp_before", "wp_after", "wpa", "EPA",
]
METRICS = ("wpa", "EPA")


def read_plays(path: Path) -> pl.DataFrame:
    files = sorted(path.glob("*.parquet")) if path.is_dir() else [path]
    return pl.read_parquet(files, columns=FIELDS)


def validate(plays: pl.DataFrame) -> None:
    if plays.is_empty() or plays.select(KEY).is_duplicated().any():
        raise ValueError("empty or duplicate game/play identities")
    missing = {k: plays[k].null_count() for k in FIELDS if plays[k].null_count()}
    if missing:
        raise ValueError(f"incomplete play data, missing by field {missing}")
    for key in [*KEY, "period", "homeTeamId", "awayTeamId", "start.pos_team.id"]:
        if not plays[key].dtype.is_integer() or (plays[key] <= 0).any():
            raise ValueError(f"invalid {key}")
    if any(not plays[key].is_finite().all() for key in METRICS):
        raise ValueError("non-finite play values")
    # WP fields stay in the starting team's perspective through turnovers.
    side = plays["start.pos_team.id"]
    home = side == plays["homeTeamId"]
    away = side == plays["awayTeamId"]
    if not (home ^ away).all():
        raise ValueError("ambiguous or missing offensive team")
    for phase in ("before", "after"):
        wp = plays[f"wp_{phase}"]
        home_wp = plays[f"home_wp_{phase}"]
        if not wp.is_between(0, 1).all() or not home_wp.is_between(0, 1).all():
            raise ValueError("invalid win probability")
        if (wp.zip_with(home, 1 - wp) - home_wp).abs().gt(1e-6).any():
            raise ValueError("inconsistent team perspective")
    if (plays["wp_after"] - plays["wp_before"] - plays["wpa"]).abs().gt(1e-6).any():
        raise ValueError("WPA does not match probability change")


def extremes(plays: pl.DataFrame, target: int | None = None) -> dict:
    validate(plays)
    report: dict = {"games": plays["game_id"].n_unique(), "plays": plays.height}
    focus = plays.filter(pl.col("id") == target) if target is not None else None
    if focus is not None and focus.height != 1:
        raise ValueError("missing or ambiguous target play")
    for metric in METRICS:
        worst = plays.sort([metric, *KEY]).row(0, named=True)
        result = {k: worst[k] for k in [*KEY, "start.pos_team.id", "period", "type.text", metric]}
        if focus is not None:
            # Competition ranks before display rounding. A tie shares the rank.
            value = focus[metric].item()
            result.update(target=value, rank=1 + (plays[metric] < value).sum())
        report[metric] = result
    return report


def compare_plays(reference: pl.DataFrame, candidate: pl.DataFrame) -> dict:
    """Report every lost/added identity, sign flip or changed value, even if the leaders match."""
    validate(reference)
    validate(candidate)
    paired = reference.join(candidate, on=KEY, how="inner", suffix="_next")
    changes = {
        k: (paired[k] != paired[k + "_next"]).sum()
        for k in FIELDS if k not in KEY
    }
    added = candidate.height - paired.height
    removed = reference.height - paired.height
    return {"added": added, "removed": removed, "changes": changes,
            "passed": not (added or removed or any(changes.values()))}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cut", type=Path, help="Season Parquet or directory of single-game Parquets")
    parser.add_argument("--reference", type=Path, help="Independent capture of the same games")
    parser.add_argument("--target", type=int, help="Play ID for an all-play rank")
    args = parser.parse_args()
    plays = read_plays(args.cut)
    print(json.dumps(extremes(plays, args.target)))
    if args.reference:
        result = compare_plays(read_plays(args.reference), plays)
        print(json.dumps(result))
        return int(not result["passed"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
