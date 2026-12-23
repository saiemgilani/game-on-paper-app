"""Offline yardage audit for two NFL usage builds from the same frozen schedule."""

import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
import sys

import polars as pl

from tools.nfl_usage import BOARDS, MIN_OPPORTUNITIES, ContractError, Row, index

YARDS = {"rush_yards": ("rushing", "CAR", "rushes"), "receiving_yards": ("receiving", "REC", "receptions")}
ROLLUPS = {"adv_player_usage": "usage_players", "adv_position_group_usage": "usage_position_groups"}
type Key = tuple[str, ...]
type Rows = dict[Key, Row]


def read_table(root: Path, table: str, year: int, digests: dict[str, str]) -> list[Row]:
    name = f"{table}_{year}.parquet"
    paths = [p for p in (root / name, root / table / name) if p.is_file()]
    if len(paths) != 1:
        raise ContractError(f"{table}: expected one file per cut")
    data = paths[0].read_bytes()
    digests[table] = hashlib.sha256(data).hexdigest()
    rows = pl.read_parquet(data).to_dicts()
    if not rows:
        raise ContractError(f"{table}: empty table")
    return rows


def check_credit(row: Row, field: str, box: Row) -> None:
    category, label, count = YARDS[field]
    lines = [
        dict(zip(group["labels"], athlete["stats"], strict=True))
        for team in box["players"] if str(team["team"]["id"]) == str(row["pos_team_id"])
        for group in team["statistics"] if group["name"] == category
        for athlete in group["athletes"] if athlete["athlete"]["id"] == row["player_id"]
    ]
    if (not row["player_id"] or len(lines) != 1 or int(lines[0]["YDS"]) != row[field]
            or int(lines[0][label]) != row[count]):
        raise ContractError(f"{field}: no unique matching box score credit")


def game_index(rows: list[Row], board: str, year: int, schedule: set[str]) -> Rows:
    games = defaultdict(list)
    for row in rows:
        games[str(row["game_id"])].append(row)
    if games.keys() != schedule:
        raise ContractError("game set differs from frozen summaries")
    # Per-game dimensions use the same ID and unassigned-name rules as season boards.
    return {
        (game, *key): row
        for game, group in games.items()
        for key, row in index([dict(r, games=1) for r in group], board, year).items()
    }


def changes(table: str, prior: Rows, candidate: Rows, yardage: bool, report: Row) -> list[tuple[Row, str, int]]:
    if prior.keys() != candidate.keys():
        raise ContractError(f"{table}: identity drift")
    fields: Counter[str] = Counter()
    peaks: dict[str, float] = {}
    edits = []
    for key, old in prior.items():
        new = candidate[key]
        if old.keys() != new.keys():
            raise ContractError(f"{table}: column drift")
        for field, value in old.items():
            other = new[field]
            if type(value) is type(other) and value == other and (not isinstance(value, float) or math.isfinite(value)):
                continue
            fields[field] += 1
            if not all(type(x) in (int, float) and math.isfinite(x) for x in (value, other)):
                raise ContractError(f"{table}: invalid change in {field}")
            delta = other - value
            if type(value) is not type(other):
                raise ContractError(f"{table}: value type drift in {field}")
            if yardage and field in YARDS and int(value) == value and int(other) == other:
                edits.append((new, field, int(delta)))
            elif "epa" in field.split("_"):
                peaks[field] = max(peaks.get(field, 0), abs(delta))
            else:
                raise ContractError(f"{table}: unrelated change in {field}")
    report[table] = {"rows": len(prior), "changed": fields, "epa_max_abs": peaks}
    return edits


def reconcile(games: Rows, board: Rows, phases: dict[str, int]) -> None:
    totals: dict[Key, Counter[str]] = defaultdict(Counter)
    for (game, *identity), row in games.items():
        if row["season_type"] != phases[game]:
            raise ContractError("season type differs from frozen schedule")
        if phases[game] == 1:
            continue
        total = totals[tuple(identity)]
        total["games"] += 1
        for field in (*YARDS, "opportunities", "touches"):
            total[field] += row[field]
    if totals.keys() != board.keys() or any(
        board[key][field] != value for key, counts in totals.items() for field, value in counts.items()
    ):
        raise ContractError("season totals differ from non-preseason game rows")


def rank_changes(prior: Rows, candidate: Rows) -> dict[str, int]:
    """Count changes including displaced teammates and ties on the qualified board."""
    def ranks(rows: Rows, field: str) -> dict[Key, int]:
        values = {k: r[field] for k, r in rows.items() if r["opportunities"] >= MIN_OPPORTUNITIES}
        places = {}
        for place, value in enumerate(sorted(values.values(), reverse=True), 1):
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ContractError("invalid ranked value")
            places.setdefault(value, place)
        return {k: places[v] for k, v in values.items()}

    result = {}
    for field in (*YARDS, "touch_share", "epa_per_opportunity"):
        old, new = ranks(prior, field), ranks(candidate, field)
        if not old or old.keys() != new.keys():
            raise ContractError("missing or changed qualifiers")
        result[field] = sum(new[k] != place for k, place in old.items())
    return result


def check_summaries(
    year: int, files: dict[str, Path], by_game: dict[str, list[tuple[Row, str]]],
) -> tuple[dict[str, int], Counter[str], int, str]:
    phases: dict[str, int] = {}
    credits: Counter[str] = Counter()
    changed_games = set()
    schedule_digest = hashlib.sha256()
    for game, path in sorted(files.items()):
        data = path.read_bytes()
        schedule_digest.update(hashlib.sha256(data).digest())
        summary = json.loads(gzip.decompress(data))
        header = summary["header"]
        phase = header["season"]["type"]
        if (str(header["id"]) != game or header["season"]["year"] != year or phase not in (1, 2, 3)
                or header["competitions"][0]["status"]["type"]["completed"] is not True):
            raise ContractError("wrong game, season or incomplete summary")
        phases[game] = phase
        for row, field in by_game.get(game, []):
            check_credit(row, field, summary["boxscore"])
            changed_games.add(game)
            credits[{1: "preseason", 2: "regular", 3: "postseason"}[phase]] += 1
    return phases, credits, len(changed_games), schedule_digest.hexdigest()


def audit(year: int, before: Path, after: Path, summaries: Path) -> Row:
    if before.resolve() == after.resolve():
        raise ContractError("expected independent input directories")
    files = {p.name.removesuffix(".json.gz"): p for p in summaries.glob("*.json.gz")}
    if not files or any(not k.isdecimal() or p.name != f"{k}.json.gz" for k, p in files.items()):
        raise ContractError("expected game ID summaries")
    digests: dict[str, dict[str, str]] = {"before": {}, "after": {}}
    tables: Row = {}
    boards: dict[str, tuple[Rows, Rows]] = {}
    for table in BOARDS:
        prior = index(read_table(before, table, year, digests["before"]), table, year)
        candidate = index(read_table(after, table, year, digests["after"]), table, year)
        changes(table, prior, candidate, table in ROLLUPS.values(), tables)
        if table in ROLLUPS.values():
            boards[table] = prior, candidate

    games: dict[str, tuple[Rows, Rows]] = {}
    group_delta: Counter[tuple[str, str, str, str]] = Counter()
    player_edits = defaultdict(list)
    for table, board in ROLLUPS.items():
        prior = game_index(read_table(before, table, year, digests["before"]), board, year, set(files))
        candidate = game_index(read_table(after, table, year, digests["after"]), board, year, set(files))
        games[table] = prior, candidate
        edits = changes(table, prior, candidate, True, tables)
        for row, field, delta in edits:
            game = str(row["game_id"])
            group_delta[game, str(row["pos_team_id"]), row["position_group"], field] += (
                delta if board == "usage_players" else -delta
            )
            if board == "usage_players":
                player_edits[game].append((row, field))

    phases, credits, changed_games, digest = check_summaries(year, files, player_edits)
    for table, board in ROLLUPS.items():
        prior, candidate = games[table]
        reconcile(prior, boards[board][0], phases)
        reconcile(candidate, boards[board][1], phases)

    if any(group_delta.values()):
        raise ContractError("position group deltas disagree with player credits")
    if not credits:
        raise ContractError("no yardage corrections to verify")
    return {
        "season": year, "games": len(files), "changed_games": changed_games, "verified_credits": credits,
        "qualified": sum(r["opportunities"] >= MIN_OPPORTUNITIES for r in boards["usage_players"][1].values()),
        "qualified_rank_changes": rank_changes(*boards["usage_players"]),
        "epa_review_required": any(t["epa_max_abs"] for t in tables.values()), "tables": tables,
        "sha256": digests, "summaries_sha256": digest,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("year", type=int)
    for name in ("before", "after", "summaries"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        report = audit(args.year, args.before, args.after, args.summaries)
    except ContractError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError, IndexError, EOFError, pl.exceptions.PolarsError):
        print("invalid frozen input", file=sys.stderr)
        return 1
    print(json.dumps(report, sort_keys=True, indent=2))
    return 2 if report["epa_review_required"] else 0


if __name__ == "__main__":
    sys.exit(main())
