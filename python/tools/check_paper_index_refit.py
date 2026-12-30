"""Read-only CFB refit preflight for #574. Run from python/ with SDV_AUTH_TOKEN.

uv run --locked python -m tools.check_paper_index_refit --season 2026

Exit 1 means wait, exit 2 means unavailable evidence. Once the producer confirms
the final republish, repeat with --confirmed-release <the reviewed identity> --release-file <local parquet>
--expected-inventory <independent play inventory SHA-256>.
This tool does not run the trainer, download play-by-play or move any pins.
"""

import argparse
from datetime import datetime
import hashlib
import io
import json
from pathlib import Path

import polars as pl
import requests

from tools.cfb_coverage import index, read_digest, rows
from tools.cfb_play_controls import GAMES, play_control
from tools.cfb_shootouts import COLUMNS
from tools.fit_paper_index import BASE_COLUMNS, EXT_COLUMNS, MIN_PLAYS_PER_TEAM, SPLITS, _cast_ids, fetch_release_assets, valid_refit_split
from tools.football_extremes import validate


TRAINER_COLUMNS = set(BASE_COLUMNS) | set(EXT_COLUMNS) | {"pass", "rush"}


def schedule(season: int) -> list[dict]:
    return rows(f"schedule?season={season}&select=season,game_id,notes,completed,start_date,"
                "season_type_id,status,home_id,away_id,home_points,away_points,fbs_participant")


def play_inventory(plays: pl.DataFrame) -> str:
    """Order-independent digest of the producer's retained plays. Numbers can legitimately skip."""
    keys = ["game_id", "game_play_number", "id"]
    inventory = plays.select(keys).sort(keys).write_csv(include_header=False, line_terminator="\n")
    return hashlib.sha256(inventory.encode()).hexdigest()


def play_blockers(season: int, games: list[dict], championship: int | None, plays: pl.DataFrame) -> list[str]:
    """Compare the entire published season to the completed schedule, even if one gate fails."""
    blockers = []
    try:
        validate(plays)
    except ValueError as exc:
        blockers.append(str(exc))
    if plays.select("game_id", "homeTeamId", "awayTeamId").n_unique() != plays["game_id"].n_unique():
        blockers.append("Team identity changes within a game")
    if plays["season"].null_count() or not (plays["season"] == season).all():
        blockers.append("Release contains unexpected play seasons")
    order = plays["game_play_number"]
    if (not order.dtype.is_integer() or order.null_count() or (order <= 0).any()
            or plays.select("game_id", "game_play_number").is_duplicated().any()):
        blockers.append("Invalid game play order")
    finals = index([game for game in games if game["completed"] is True], "game_id")
    required = {k for k, game in finals.items() if game["fbs_participant"] is True}
    if not required or any(type(game["fbs_participant"]) is not bool for game in finals.values()):
        blockers.append("Cannot establish the FBS schedule")
    if championship is not None:
        required.add(championship)
    last = index(plays.sort("game_play_number").group_by("game_id").last().to_dicts(), "game_id")
    if missing := sorted(required - last.keys()):
        blockers.append(f"Missing required finals: {missing}")
    if pending := sorted(last.keys() - finals.keys()):
        blockers.append(f"Released games without a completed schedule row: {pending}")
    pairs = (("homeTeamId", "home_id"), ("awayTeamId", "away_id"),
             ("homeScore", "home_points"), ("awayScore", "away_points"))
    mismatches = sorted(game for game in last.keys() & finals.keys()
                        if any(last[game][k] is None or last[game][k] != finals[game][v] for k, v in pairs))
    if mismatches:
        blockers.append(f"Terminal teams or scores disagree with the schedule: {mismatches}")
    if season == 2026:
        for game in GAMES:
            report = play_control(game, plays.filter(pl.col("game_id") == game))
            if not report["passed"]:
                blockers.append(f"Play control {game}: {report['failure']}")
    return blockers


def _binary_flag(series: pl.Series) -> bool:
    """Accept Boolean and zero/one flags used by the fit expressions."""
    return not series.null_count() and (series.dtype == pl.Boolean or (
        series.dtype.is_numeric() and ((series == 0) | (series == 1)).all()))


def _drive_blockers(scrimmage: pl.DataFrame) -> list[str]:
    """Mirror the extended fit's physical first-row field position per drive."""
    blockers: list[str] = []
    ids = scrimmage["drive.id"]
    if ids.null_count() or (ids.dtype == pl.String and (ids.str.strip_chars() == "").any()):
        return ["Missing scrimmage drive IDs"]
    if ids.dtype == pl.String and (ids != ids.str.strip_chars()).any():
        blockers.append("Padded scrimmage drive IDs can split one drive across trainer groups")
    starts = scrimmage.group_by("game_id", "pos_team_id", "drive.id").agg(
        first=pl.col("game_play_number").first(),
        earliest=pl.col("game_play_number").min(),
        yards=pl.col("start.yardsToEndzone").first(),
        outcomes=pl.col("drive.isScore").n_unique(),
    )
    # The extended trainer uses .any() on Boolean drive flags, not a
    # numeric mean. Nulls can silently make a scoring opportunity disappear.
    for name in ("scoring_opp", "drive.isScore"):
        if scrimmage[name].dtype != pl.Boolean or scrimmage[name].null_count():
            blockers.append(f"Invalid scrimmage drive flag: {name}")
    # A single flipped snap changes .any() on an otherwise scoreless
    # drive. Unlike scoring_opp, the drive outcome is repeated throughout.
    conflicts = starts.filter(pl.col("outcomes") > 1)
    if conflicts.height:
        first = conflicts.sort("game_id", "earliest").select("game_id", "drive.id").row(0)
        blockers.append(f"Conflicting drive.isScore in {conflicts.height} drives, first game/drive {first}")
    if not starts["yards"].dtype.is_numeric() or not starts["yards"].is_between(0, 100).fill_null(False).all():
        blockers.append("Invalid scrimmage drive starting field position")
    # Reordering entire drives is harmless. Reordering snaps can change
    # the fit while leaving the sorted play inventory digest unchanged.
    changed = starts.filter(pl.col("first") != pl.col("earliest"))
    if changed.height:
        games = changed["game_id"].unique().sort()
        blockers.append(f"Out-of-order drive starts in games: {games.head(10).to_list()} ({changed.height} drives)")
    return blockers


def trainer_blockers(plays: pl.DataFrame, *, exclusions: list[dict] | None = None) -> list[str]:
    """Check the actual fit inputs, even when a ranking projection looks complete."""
    missing = sorted(TRAINER_COLUMNS - set(plays.columns))
    if missing:
        return [f"Missing trainer columns: {missing}"]
    if not _binary_flag(plays["scrimmage_play"]):
        return ["Invalid scrimmage play selection"]
    selected = pl.col("scrimmage_play").cast(pl.Boolean)
    scrimmage = plays.filter(selected)
    blockers = []
    # Count both sides even when no scrimmage rows survive in a game.
    # A third team in one game cannot compensate for a missing side elsewhere.
    # Compare the trainer's exact join keys. Numeric equality can silently
    # count 84.0 as team 84 even though the trainer joins "84.0" to "84".
    sides = [selected & (pl.col("pos_team_id") == pl.col(k)) for k in ("homeTeamId", "awayTeamId")]
    coverage = _cast_ids(plays).group_by("game_id").agg(
        sides[0].sum().alias("home"), sides[1].sum().alias("away"), selected.sum().alias("total"),
    ).sort("game_id")
    invalid = coverage.filter((pl.col("home") == 0) | (pl.col("away") == 0)
                              | (pl.col("home") + pl.col("away") != pl.col("total")))
    if invalid.height:
        blockers.append(f"Missing or unexpected scrimmage team in games: {invalid['game_id'].to_list()}")
    if exclusions is not None:
        # The fit already excludes short games. Make those visible without
        # making its filter a new requirement for the producer release.
        exclusions.extend(coverage.filter(pl.min_horizontal("home", "away") < MIN_PLAYS_PER_TEAM).to_dicts())
    if scrimmage["pos_team_id"].ne_missing(scrimmage["start.pos_team.id"]).any():
        blockers.append("Trainer possession differs from the starting offense")
    # The trainer computes means on these indicators. Nulls silently
    # change the denominator even with a matching play inventory.
    flags = ["pass", "rush", "EPA_success", "EPA_explosive", "havoc", "is_pos_team_turnover"]
    bad_flags = [field for field in flags if not _binary_flag(scrimmage[field])]
    if bad_flags:
        blockers.append(f"Invalid scrimmage indicators: {bad_flags}")
    # Some fumbles have neither designation, but a snap must not enter
    # both the rushing and passing populations.
    if not {"pass", "rush"}.intersection(bad_flags):
        both = scrimmage.filter(pl.col("pass").cast(pl.Boolean) & pl.col("rush").cast(pl.Boolean))
        if both.height:
            first = both.select("game_id", "game_play_number").row(0)
            blockers.append(f"Ambiguous pass and rush ({both.height} affected), first game/order {first}")
    # Recompute the producer's EPA flags independently of their binary encoding.
    epa = scrimmage["EPA"]
    if not epa.dtype.is_numeric() or epa.null_count() or not epa.is_finite().all():
        blockers.append("Missing or non-finite scrimmage EPA")
    if epa.dtype.is_numeric():
        expected = {"EPA_success": pl.col("EPA") > 0}
        if not {"pass", "rush"}.intersection(bad_flags):
            expected["EPA_explosive"] = (
                (pl.col("pass").cast(pl.Boolean) & (pl.col("EPA") >= 2.4))
                | (pl.col("rush").cast(pl.Boolean) & (pl.col("EPA") >= 1.8))
            )
        for field, rule in expected.items():
            if field in bad_flags:
                continue
            stale = scrimmage.filter(pl.col(field).cast(pl.Boolean) != rule)
            if stale.height:
                first = stale.sort("game_id", "game_play_number").select("game_id", "game_play_number").row(0)
                blockers.append(f"{field} disagrees with EPA ({stale.height} affected), first game/order {first}")
    blockers.extend(_drive_blockers(scrimmage))
    # The CFB trainer sums these snaps after filling null points with 0.
    # Negative values occur in both real cuts and must remain signed.
    if scrimmage["scoring_opp"].dtype == pl.Boolean:
        points = scrimmage.filter(pl.col("scoring_opp"))["pos_score_pts"]
        if not points.dtype.is_numeric() or points.null_count() or not points.is_finite().all():
            blockers.append("Invalid scoring opportunity points")
    return blockers


def unsettled_fbs(game: dict) -> bool:
    """Unfinished FBS games would otherwise disappear from both sides of play_blockers."""
    if game.get("fbs_participant") is False:
        return False
    if game.get("completed") is False and game.get("status") in {"STATUS_CANCELED", "STATUS_CANCELLED"}:
        return False
    home, away = game.get("home_id"), game.get("away_id")
    scores = game.get("home_points"), game.get("away_points")
    return (game.get("fbs_participant") is not True or game.get("completed") is not True
            or game.get("status") != "STATUS_FINAL" or home == away
            or any(type(team) is not int or team <= 0 for team in (home, away))
            or any(type(score) is not int or score < 0 for score in scores) or scores[0] == scores[1])


def check(season: int, games: list[dict], assets: dict[str, dict], confirmed: str | None,
          release_file: Path | None = None, expected_inventory: str | None = None) -> dict:
    """A tag or a new timestamp alone cannot prove the last batch was published."""
    if not games or any(game["season"] != season for game in games):
        raise ValueError("Missing or mixed-season schedule")
    index(games, "game_id")
    finals = [
        g for g in games
        if g.get("season_type_id") == 3
        and str(g.get("notes")).startswith("College Football Playoff National Championship")
    ]
    blockers = []
    final = finals[0] if len(finals) == 1 else {}
    if final.get("completed") is not True or final.get("fbs_participant") is not True or unsettled_fbs(final):
        blockers.append("No unique completed CFP national championship")
    if pending := sorted(game["game_id"] for game in games if unsettled_fbs(game)):
        blockers.append(f"Unsettled FBS schedule rows: {pending}")
    name = f"play_by_play_{season}.parquet"
    asset = assets.get(name)
    identity = None
    exclusions: list[dict] | None = None
    if not asset or not asset.get("updated_at") or asset.get("size", 0) <= 0:
        blockers.append(f"Missing release asset {name}")
    else:
        published = datetime.fromisoformat(asset["updated_at"])
        if not asset.get("digest"):
            blockers.append("Missing release SHA-256")
        else:
            identity = f"{name}:{asset['size']}:{asset['updated_at']}:{asset['digest']}"
        if final and published <= datetime.fromisoformat(final["start_date"]):
            blockers.append("Release predates the championship")
        if not identity or confirmed != identity:
            blockers.append("Confirm this exact release with the reprocessing owner")
        if release_file is None:
            blockers.append("Supply the released Parquet with --release-file")
        else:
            # Hash and parse the same bytes, even if a refresh replaces the path.
            data = release_file.read_bytes()
            digest = "sha256:" + hashlib.sha256(data).hexdigest()
            if len(data) != asset["size"] or digest != asset.get("digest"):
                blockers.append("Local Parquet does not match the release size and SHA-256")
            else:
                available = pl.read_parquet_schema(data)
                fields = sorted((TRAINER_COLUMNS & set(available)) - set(COLUMNS))
                plays = pl.read_parquet(io.BytesIO(data), columns=[*COLUMNS, *fields])
                excluded: list[dict] = []
                issues = trainer_blockers(plays, exclusions=excluded)
                blockers.extend(issues)
                if not issues:
                    exclusions = excluded
                if expected_inventory != play_inventory(plays):
                    blockers.append("Missing or mismatched independent play inventory")
                blockers.extend(play_blockers(season, games, final.get("game_id"), plays))
    train, holdout = SPLITS["cfb"]
    # verify_refit_input checks the last holdout's bytes. An earlier
    # holdout must never be allowed to authorize a later season.
    if not valid_refit_split(train, holdout, season):
        blockers.append("Review the trainer split before fitting this season")
    return {
        "season": season, "championship_game": final.get("game_id"),
        "release": identity, "digest": asset.get("digest") if asset else None, "train": list(train), "holdout": list(holdout),
        "below_trainer_play_floor": exclusions,
        "blockers": blockers, "ready_for_review": not blockers,
    }


def preflight(season: int, confirmed: str | None, release_file: Path | None, inventory: str | None) -> dict:
    games = schedule(season)
    assets = fetch_release_assets("cfb")
    result = check(season, games, assets, confirmed, release_file, inventory)
    if result["ready_for_review"] and read_digest(games) != read_digest(schedule(season)):
        result["ready_for_review"] = False
        result["blockers"].append("Schedule changed during preflight")
    if result["ready_for_review"]:
        name = f"play_by_play_{season}.parquet"
        if assets[name] != fetch_release_assets("cfb").get(name):
            result["ready_for_review"] = False
            result["blockers"].append("Season release changed during preflight")
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--season", type=int, required=True)
    parser.add_argument("--confirmed-release")
    parser.add_argument("--release-file", type=Path)
    parser.add_argument("--expected-inventory", help="SHA-256 from the independent full-season replay")
    args = parser.parse_args()
    try:
        result = preflight(args.season, args.confirmed_release, args.release_file, args.expected_inventory)
    except (KeyError, TypeError, ValueError, OSError, requests.RequestException, pl.exceptions.PolarsError) as exc:
        parser.exit(2, f"Refit evidence unavailable ({type(exc).__name__}). Check SDV_AUTH_TOKEN and the release.\n")
    print(json.dumps(result, indent=2))
    return int(not result["ready_for_review"])


if __name__ == "__main__":
    raise SystemExit(main())
