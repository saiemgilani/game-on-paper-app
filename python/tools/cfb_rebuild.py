"""Check local CFB rebuild controls before publishing any data."""

import argparse
import json
from pathlib import Path

import polars as pl

from tools.cfb_coverage import CONTROLS, index
from tools.cfb_shootouts import COLUMNS, shootout
from tools.cfb_shootouts import CONTROLS as SHOOTOUTS
from tools.nfl_usage import ContractError, Row

SCHEDULE = ["game_id", "completed", "home_id", "away_id", "home_points", "away_points"]
SUMMARY = ["game_id", "pbp_partial", "home_team_id", "away_team_id", "home_score", "away_score"]


def story_controls(schedule: list[Row], summary: list[Row]) -> Row:
    finals = index(schedule, "game_id")
    stories = index(summary, "game_id")
    expected = CONTROLS.keys()
    if finals.keys() != expected or stories.keys() != expected:
        raise ContractError("expected exactly the 50 schedule and story controls")
    failed = []
    for game, partial in CONTROLS.items():
        final, story = finals[game], stories[game]
        if (final["completed"] is not True or story["pbp_partial"] is not partial
                or final["home_id"] == final["away_id"]
                or not all(_side_matches(side, final, story) for side in ("home", "away"))):
            failed.append(game)
    return {"stories": len(stories), "failed_controls": sorted(failed), "passed": not failed}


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
