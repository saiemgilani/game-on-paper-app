"""Read-only nfl_model_pbp halftime audit. See docs/football-contracts.md."""

import argparse
import hashlib
import io
import json
from pathlib import Path

import polars as pl

KEY = ["game_id", "play_id"]
CONTEXT = ["qtr", "home_team", "away_team", "play_type"]
WP = ["wp", "home_wp", "away_wp"]
POST = ["home_wp_post", "away_wp_post"]
COLUMNS = ["season", *KEY, *CONTEXT, "posteam", "desc", *WP, *POST, "wpa"]


def read_cut(path: Path, season: int, expected: str | None = None) -> tuple[str, pl.DataFrame]:
    data = path.read_bytes()
    digest = "sha256:" + hashlib.sha256(data).hexdigest()
    if expected is not None and digest != expected:
        raise ValueError("Baseline does not match the release SHA-256")
    plays = pl.read_parquet(io.BytesIO(data), columns=COLUMNS)
    if (plays.is_empty() or not plays["season"].dtype.is_integer() or plays["season"].null_count()
            or not (plays["season"] == season).all()):
        raise ValueError("Missing or mixed-season release")
    if (not plays["qtr"].dtype.is_integer() or any(not plays[k].dtype.is_float() for k in (*WP, *POST, "wpa"))
            or any(plays[k].dtype != pl.String for k in ("game_id", "home_team", "away_team", "posteam", "desc", "play_type"))):
        raise ValueError("Unexpected halftime column types")
    if (not plays["play_id"].dtype.is_integer() or plays["play_id"].null_count()
            or plays["game_id"].null_count() or plays.select(KEY).is_duplicated().any()):
        raise ValueError("Invalid or duplicate play identity")
    if not plays["game_id"].str.starts_with(f"{season}_").all():
        raise ValueError("Game identity does not match the release season")
    return digest, plays


def check_boundary(last: dict, marker: dict, kick: dict) -> None:
    """The SDK fills the marker from the next valued play, even if posteam lingers from Q2."""
    home, away = kick["home_team"], kick["away_team"]
    if (not home or not away or home == away or not kick["game_id"].endswith(f"_{away}_{home}")
            or any((r["home_team"], r["away_team"]) != (home, away) for r in (last, marker))
            or any(r["posteam"] not in (home, away) for r in (last, kick))
            or marker["posteam"] not in (None, home, away)):
        raise ValueError("Invalid team identities")
    if (last["qtr"] != 2 or marker["qtr"] != 2 or kick["qtr"] != 3
            or not last["play_type"] or marker["play_type"] is not None or kick["play_type"] != "kickoff"):
        raise ValueError("Expected Q2 play, halftime marker, then Q3 kickoff in file order")
    for row in (last, kick):
        wp = row["wp"]
        if wp is None or not 0 <= wp <= 1:
            raise ValueError("Missing or invalid play WP")
        home_wp = wp if row["posteam"] == home else 1 - wp
        if row["home_wp"] != home_wp or row["away_wp"] != 1 - home_wp:
            raise ValueError("Inconsistent play WP perspective")
    if any(marker[k] != kick[k] for k in WP) or marker["wpa"] != 0:
        raise ValueError("Marker must carry the kickoff WP and zero WPA")
    expected_post = (kick["home_wp"], kick["away_wp"])
    if tuple(marker[k] for k in POST) not in ((None, None), expected_post):
        raise ValueError("Inconsistent marker post-WP")
    if last["play_type"] == "qb_kneel":
        if any(last[k] is not None for k in (*POST, "wpa")):
            raise ValueError("Expected uncredited kneel")
        return
    side = "home_wp" if last["posteam"] == home else "away_wp"
    if tuple(last[k] for k in POST) != expected_post or last["wpa"] != kick[side] - last[side]:
        raise ValueError("Incorrect Q2 post-WP or possession-relative WPA")


def audit(plays: pl.DataFrame, digest: str) -> tuple[dict, dict]:
    mismatches, failures, boundaries = [], [], {}
    named = kneels = 0
    games = plays.partition_by("game_id", maintain_order=True)
    for frame in games:
        game = frame["game_id"][0]
        marks = frame["desc"].eq("END QUARTER 2").arg_true()
        if len(marks) != 1 or not 0 < marks[0] < frame.height - 1:
            failures.append({"game": game, "reason": "Missing, duplicated or isolated halftime marker"})
            continue
        last, marker, kick = frame.slice(marks[0] - 1, 3).to_dicts()
        try:
            check_boundary(last, marker, kick)
        except ValueError as exc:
            failures.append({"game": game, "marker": marker["play_id"], "reason": str(exc)})
            continue
        # Compare the credited play and kickoff independently of any marker label correction.
        boundaries[game] = (
            tuple(last[k] for k in ("play_id", *CONTEXT, "posteam", *WP, *POST, "wpa")),
            marker["play_id"],
            tuple(kick[k] for k in ("play_id", "posteam", *WP)),
        )
        kneels += last["play_type"] == "qb_kneel"
        if marker["posteam"] is not None:
            named += 1
            if marker["posteam"] != kick["posteam"]:
                mismatches.append({"game": game, "marker": marker["play_id"],
                                   "posteam": marker["posteam"], "wp_team": kick["posteam"]})
    return {
        "digest": digest, "plays": plays.height, "games": len(games), "verified": len(boundaries),
        "uncredited_kneels": kneels, "named_markers": named, "label_mismatches": len(mismatches),
        "unsafe_posteam_joins": mismatches, "failures": failures,
    }, boundaries


def compare(season: int, release: Path, expected: str, candidate: Path | None = None) -> dict:
    digest, plays = read_cut(release, season, expected)
    baseline, before = audit(plays, digest)
    report = {"season": season, "release": baseline, "passed": not baseline["failures"]}
    if candidate is not None:
        digest, replay = read_cut(candidate, season)
        if not replay.select(KEY).equals(plays.select(KEY)):
            raise ValueError("Replay changed the ordered play inventory")
        result, after = audit(replay, digest)
        changed = sorted(game for game in before.keys() & after.keys() if before[game] != after[game])
        existing = {item["game"] for item in baseline["unsafe_posteam_joins"]}
        new = sorted(item["game"] for item in result["unsafe_posteam_joins"] if item["game"] not in existing)
        report.update(candidate=result, changed_boundaries=changed, new_label_mismatches=new,
                      passed=report["passed"] and not result["failures"] and not changed and not new)
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("season", type=int)
    parser.add_argument("release", type=Path)
    parser.add_argument("--digest", required=True, help="GitHub release digest (sha256:...)")
    parser.add_argument("--candidate", type=Path)
    args = parser.parse_args()
    try:
        result = compare(args.season, args.release, args.digest, args.candidate)
    except (OSError, ValueError, TypeError, pl.exceptions.PolarsError) as exc:
        print(json.dumps({"error": str(exc)}))
        return 2
    print(json.dumps(result, indent=2, allow_nan=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
