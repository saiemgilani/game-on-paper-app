"""Check local CFB rebuild controls before publishing any data."""

import argparse
import json
from pathlib import Path

import polars as pl

from tools.cfb_coverage import CONTROLS, index, matches_control, read_digest
from tools.cfb_shootouts import COLUMNS, shootout
from tools.cfb_shootouts import CONTROLS as SHOOTOUTS
from tools.nfl_usage import ContractError, Row

SCHEDULE = ["game_id", "completed", "home_id", "away_id", "home_points", "away_points"]
SUMMARY = [
    "game_id", "pbp_partial", "home_team_id", "away_team_id", "home_score", "away_score",
    "winner_team_id", "loser_team_id", "margin", "decided", "periods_agree", "n_periods", "overtime",
]
PERIODS = ["game_id", "period", "period_label", "is_overtime", "home_pts", "away_pts", "home_cum", "away_cum"]
# Bind to the independent 50-game capture, including the Q2 scoring correction
# in 282852229. Reconcile changed upstream inputs before updating either digest.
SCHEDULE_SHA256 = "793651e6d0a3fe6e6fb7f36d05c11b7502ac9d483b1891e2f8351850b4bfee81"
PERIODS_SHA256 = "f6ecca949ae57f9642390426b280a735a3e974462c28a06f33c1d40f796fe0e8"


def story_controls(schedule: list[Row], summary: list[Row], periods: list[Row]) -> Row:
    finals = index(schedule, "game_id")
    stories = index(summary, "game_id")
    expected = CONTROLS.keys()
    if finals.keys() != expected or stories.keys() != expected:
        raise ContractError("expected exactly the 50 schedule and story controls")
    failed = []
    for game in CONTROLS:
        final, story = finals[game], stories[game]
        if (final["completed"] is not True or not matches_control(game, story)
                or final["home_id"] == final["away_id"]
                or not all(_side_matches(side, final, story) for side in ("home", "away"))
                or not _result_matches(final, story)):
            failed.append(game)
    schedule_ok = read_digest(schedule) == SCHEDULE_SHA256
    periods_ok = read_digest(periods) == PERIODS_SHA256
    return {"stories": len(stories), "failed_controls": sorted(failed), "periods": len(periods),
            "schedule_matched": schedule_ok, "periods_matched": periods_ok,
            "passed": not failed and schedule_ok and periods_ok}


def _result_matches(final: Row, story: Row) -> bool:
    margin = final["home_points"] - final["away_points"]
    winner, loser = ("home", "away") if margin > 0 else ("away", "home")
    return (story["decided"] is True
            and all(type(story[k]) is int for k in ("margin", "winner_team_id", "loser_team_id"))
            and story["margin"] == abs(margin)
            and story["winner_team_id"] == final[f"{winner}_id"]
            and story["loser_team_id"] == final[f"{loser}_id"])


def _side_matches(side: str, final: Row, story: Row) -> bool:
    team, points = final[f"{side}_id"], final[f"{side}_points"]
    return (type(team) is int and team > 0 and type(story[f"{side}_team_id"]) is int
            and team == story[f"{side}_team_id"]
            and type(points) is int and points >= 0 and type(story[f"{side}_score"]) is int
            and points == story[f"{side}_score"])


def candidate(path: Path) -> list[Row]:
    reports = [shootout(game, pl.read_parquet(path / f"{game}.parquet", columns=COLUMNS)) for game in SHOOTOUTS]
    reports.append(story_controls(
        pl.read_parquet(path / "schedule.parquet", columns=SCHEDULE).to_dicts(),
        pl.read_parquet(path / "story-summary.parquet", columns=SUMMARY).to_dicts(),
        pl.read_parquet(path / "story-periods.parquet", columns=PERIODS).to_dicts(),
    ))
    return reports


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory of captured replay controls")
    args = parser.parse_args()
    try:
        reports = candidate(args.directory)
    except (ValueError, KeyError, TypeError, OSError, pl.exceptions.PolarsError) as exc:
        parser.error(str(exc))
    print(json.dumps(reports))
    return int(not all(report["passed"] is True for report in reports))


if __name__ == "__main__":
    raise SystemExit(main())
