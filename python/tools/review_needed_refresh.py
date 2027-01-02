"""Read-only review of two Most Needed builds, after a possession recount.

Supply the new season's expected team IDs from the independent recount.
The comparison never connects to a service, writes a copy or enables a job.
"""

import argparse
import json
import math
from datetime import date
from pathlib import Path

COLUMNS = ["id", "name", "mpg", "games", "better", "per100", "points"]


def _read(path: Path) -> dict:
    def unique(pairs):
        result = dict(pairs)
        if len(result) != len(pairs):
            raise ValueError("duplicate object member")
        return result

    return json.loads(path.read_text(encoding="utf8"), object_pairs_hook=unique)


def _load(path: Path) -> dict:
    data = _read(path)
    if (
        set(data) != {"columns", "seasons"}
        or data["columns"] != COLUMNS
        or not isinstance(data["seasons"], dict)
    ):
        raise ValueError("unrecognized saved copy")
    return data["seasons"]


def _positive(value):
    return type(value) is int and value > 0


def _number(value):
    return type(value) in (float, int) and math.isfinite(value)


def _check_team(team, seen):
    games, rows = team["games"], team["rows"]
    if (
        set(team) != {"games", "rows"}
        or not _positive(games)
        or not isinstance(rows, list)
        or not 1 <= len(rows) <= 5
    ):
        raise ValueError("invalid team total or player count")
    previous = math.inf
    for row in rows:
        if not isinstance(row, list) or len(row) != len(COLUMNS):
            raise ValueError("wrong player columns")
        player, name, minutes, played, better, per100, points = row
        if player is not None:
            if not _positive(player) or player in seen:
                raise ValueError("duplicate or invalid player identifier")
            seen.add(player)
        if (
            not isinstance(name, str)
            or not name.strip()
            or not _positive(played)
            or played > games
        ):
            raise ValueError("invalid player name or games")
        if not all(_number(n) for n in (minutes, better, per100, points)):
            raise ValueError("invalid measure")
        if minutes <= 0 or points <= 0 or points > previous:
            raise ValueError("invalid minutes, loss or ordering")
        previous = points


def _canonical(value) -> str:
    """Ignore object key order while preserving JSON types, including true vs 1."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def review(previous: Path, candidate: Path, recount: Path, today: date) -> dict:
    old, new = _load(previous), _load(candidate)
    receipt = _read(recount)
    if receipt.get("recount_complete") is not True or not _positive(receipt["season"]):
        raise ValueError("recount not confirmed")
    season = str(receipt["season"])
    through = date.fromisoformat(receipt["through"])
    if (
        through > today
        or through.year not in (int(season), int(season) - 1)
        or through.isoformat() != new[season]["through"]
    ):
        raise ValueError("candidate cutoff differs from the completed recount")
    if _canonical({k: v for k, v in old.items() if k != season}) != _canonical(
        {k: v for k, v in new.items() if k != season}
    ):
        raise ValueError("unrelated seasons changed")
    if season in old and through < date.fromisoformat(old[season]["through"]):
        raise ValueError("older cutoff")
    if set(new[season]) != {"through", "teams"}:
        raise ValueError("unexpected season fields")
    teams = new[season]["teams"]
    expected = receipt["team_ids"]
    if (
        not isinstance(expected, list)
        or not expected
        or not all(_positive(team) for team in expected)
    ):
        raise ValueError("missing expected team identifiers")
    if len(set(expected)) != len(expected) or set(map(str, expected)) != set(teams):
        raise ValueError("team coverage differs from recount")
    seen = set()
    for team in teams.values():
        _check_team(team, seen)
    unchanged = _canonical(old.get(season)) == _canonical(new[season])
    return {
        "action": "unchanged" if unchanged else "review",
        "through": through.isoformat(),
        "season": int(season),
        "teams": len(teams),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("previous", "candidate", "recount"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        result = review(args.previous, args.candidate, args.recount, date.today())
    except OSError, ValueError, KeyError, TypeError, AttributeError, OverflowError:
        parser.error(
            "hold the previous copy and check the two builds and recount receipt"
        )
    print(json.dumps(result))


if __name__ == "__main__":
    main()
