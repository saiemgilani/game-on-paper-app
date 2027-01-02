"""Check a new most needed players file (tools/build_most_needed.py) against the one that serves, before .github/workflows/most-needed.yml uploads it.

The limits come from real files of 2026-27. The first week of December moves a shown player 0.20 points a game on average, December 23 to January 1 0.10 and
December 8 to January 1 0.26, with 94%, 95% and 89% of the players kept; the possessions recount of January 2027 moved nobody in the finished season by more than 0.1. A file past a
limit may still be right, after a correction or a missed month: look at it, then run the workflow by hand with `accept_changes`, which skips only
the two comparisons (`moved` and `settled`).

    python tools/check_most_needed.py new.json --previous serving.json ../astro/src/static/mbb-most-needed.json --today 2027-01-05

Prints a line a season. Exits 1 with every problem found.
"""

import argparse
import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

if __package__:
    from tools.build_most_needed import COLUMNS, MULTIPLIER, SHOWN
else:
    from build_most_needed import COLUMNS, MULTIPLIER, SHOWN

Season = dict[str, Any]
#: Division I had 365 teams in 2026 and 2027, and 359 of them had the five games a rating needs on December 1, 2026.
TEAMS = 350
#: The largest loss seen is 5.9 points a game, and 0.2% of the players shown have no ESPN id.
MOST_POINTS, NO_ID = 9.0, 0.03
#: Newer than this from December to March: the longest break, at Christmas, is under a week.
STALE_DAYS = 10
#: The season being played, against the file that serves: average move in points a game, and share of its players still shown.
MOVED, KEPT = 0.35, 0.8
#: A finished season: no player moves more than this, and nearly all stay.
SETTLED_MOVE, SETTLED_KEPT = 0.2, 0.98


def season_of(day: date) -> int:
    """The ending year of the season a day falls in; November starts one."""
    return day.year + (day.month >= 11)


def rows_wrong(season: str, teams: dict[str, Any]) -> list[str]:
    """What is wrong with a season's rows on their own: the page prints them as they are."""
    wrong, ids = [], []
    for team, t in teams.items():
        points = [r[6] for r in t["rows"]]
        if not 1 <= len(points) <= SHOWN or points != sorted(points, reverse=True):
            wrong.append(f"{season}: team {team} has {len(points)} players, or they are out of order")
        for pid, name, mpg, games, better, per_100, pts in t["rows"]:
            ids.append(pid)
            ok = (
                isinstance(name, str)
                and len(name) > 2
                and 15 <= mpg <= 45
                and t["games"] <= 2 * games <= 2 * t["games"]
                and 0 < pts <= MOST_POINTS
                and abs(per_100 - MULTIPLIER * mpg / 40 * better) < 0.06
            )
            if not ok:
                wrong.append(f"{season}: team {team}: {name}'s numbers can't be right: {[mpg, games, better, per_100, pts]}")
    known = [i for i in ids if i is not None]
    if len(known) != len(set(known)):
        wrong.append(f"{season}: a player is on two teams")
    if len(ids) - len(known) > NO_ID * len(ids):
        wrong.append(f"{season}: {len(ids) - len(known)} of {len(ids)} players have no ESPN id")
    return wrong


def compare(new: Season, old: Season) -> tuple[float, float, float]:
    """Average and largest move in points a game of the players in both, and the share of the old ones still shown."""
    a, b = ({(team, r[1]): r[6] for team, t in s["teams"].items() for r in t["rows"]} for s in (new, old))
    moves = [round(abs(a[k] - b[k]), 1) for k in a.keys() & b.keys()]
    return (sum(moves) / len(moves), max(moves), len(moves) / len(b)) if moves else (0.0, 0.0, 0.0)


def check(new: dict[str, Any], previous: list[dict[str, Any]], today: date, accept_changes: bool = False) -> tuple[list[str], list[str]]:
    """A line a season, and every problem found.

    Args:
        new: The file to check.
        previous: The files that can serve now; each season is compared with the one that runs through the latest day,
            the first of them on a tie. The page prefers the release's file then, so that one goes first.
        today: The day of the run.
        accept_changes: Skip the two comparisons with the serving numbers.

    Returns:
        tuple: The lines to print, and the problems (none: the file may go out).
    """
    current = season_of(today)
    if new.get("columns") != COLUMNS or sorted(new.get("seasons", {})) != [str(current - 1), str(current)]:
        return [], [f"the file should hold {COLUMNS} for {current - 1} and {current}"]
    lines, wrong = [], []
    for season, s in new["seasons"].items():
        through, playing = date.fromisoformat(s["through"]), int(season) == current
        wrong += rows_wrong(season, s["teams"])
        old = max((p["seasons"][season] for p in previous if season in p["seasons"]), key=lambda o: o["through"], default=None)
        if len(s["teams"]) < TEAMS:
            wrong.append(f"{season}: {len(s['teams'])} teams, and there should be {TEAMS} or more")
        if lost := sorted(set(old["teams"] if old else ()) - set(s["teams"])):
            wrong.append(f"{season}: {len(lost)} teams of the file that serves are gone: {lost[:10]}")
        if through > today or season_of(through) != int(season):
            wrong.append(f"{season}: runs through {through}")
        if playing and today.month in (12, 1, 2, 3) and through < today - timedelta(days=STALE_DAYS):
            wrong.append(f"{season}: no game after {through}, so the source files have stopped")
        if old is None:
            lines.append(f"{season}: {len(s['teams'])} teams through {through}, the first file of the season")
            continue
        if s["through"] < old["through"]:
            wrong.append(f"{season}: runs through {through}, and the file that serves through {old['through']}")
        mean, most, kept = compare(s, old)
        lines.append(f"{season}: {len(s['teams'])} teams, {old['through']} to {through}: players move {mean:.2f} points on average, {most:.1f} at most; {kept:.1%} still shown")
        if not accept_changes and playing and (mean > MOVED or kept < KEPT):
            wrong.append(f"{season}: the numbers moved more than a few weeks of games move them")
        if not accept_changes and not playing and (most > SETTLED_MOVE or kept < SETTLED_KEPT):
            wrong.append(f"{season}: a finished season changed")
    return lines, wrong


def main() -> None:
    """Check and print."""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("new", type=Path)
    ap.add_argument("--previous", type=Path, nargs="+", required=True)
    ap.add_argument("--today", type=date.fromisoformat, required=True)
    ap.add_argument("--accept-changes", action="store_true")
    args = ap.parse_args()
    new, *previous = (json.loads(p.read_text(encoding="utf-8")) for p in (args.new, *args.previous))
    lines, wrong = check(new, previous, args.today, args.accept_changes)
    print("\n".join(lines))
    if wrong:
        raise SystemExit("\n".join(wrong[:40]))


if __name__ == "__main__":
    main()
