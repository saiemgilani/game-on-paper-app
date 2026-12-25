"""Offline yardage audit for two NFL usage builds from the same frozen schedule."""

import argparse
from collections import Counter, defaultdict
import gzip
import hashlib
import json
import math
from pathlib import Path
import sys
import zlib

import polars as pl

from tools.nfl_completion_review import completion_inventory
from tools.nfl_usage import BOARDS, MIN_OPPORTUNITIES, ContractError, Row, index, same

YARDS = {"rush_yards": ("rushing", "CAR", "rushes"), "receiving_yards": ("receiving", "REC", "receptions")}
ROLLUPS = {"adv_player_usage": "usage_players", "adv_position_group_usage": "usage_position_groups"}
GAME_TABLES = {
    **ROLLUPS,
    "adv_team_usage": "usage_teams",
    "adv_drive_scripting": "usage_drive_scripting",
    "adv_position_group_tackles": "usage_position_group_tackles",
    "adv_tackles": "usage_tackles",
    "adv_st_blocks": "usage_st_blocks",
    "adv_st_kickers": "usage_st_kickers",
    "adv_st_punters": "usage_st_punters",
    "adv_st_returners": "usage_st_returners",
    "adv_st_team": "usage_st_team",
}
type Key = tuple[str, ...]
type Rows = dict[Key, Row]


def table_path(root: Path, table: str, year: int) -> Path:
    name = f"{table}_{year}.parquet"
    paths = [p for p in (root / name, root / table / name) if p.is_file()]
    if len(paths) != 1:
        raise ContractError(f"{table}: expected one file per cut")
    return paths[0]


def fingerprint(root: Path, year: int) -> dict[str, str]:
    return {
        name: hashlib.sha256(table_path(root, name, year).read_bytes()).hexdigest()
        for name in (*BOARDS, *GAME_TABLES)
    }


def read_table(root: Path, table: str, year: int, digests: dict[str, str]) -> list[Row]:
    data = table_path(root, table, year).read_bytes()
    if hashlib.sha256(data).hexdigest() != digests[table]:
        raise ContractError(f"{table}: input changed during audit")
    rows = pl.read_parquet(data).to_dicts()
    if not rows:
        raise ContractError(f"{table}: empty table")
    if (table in ROLLUPS or table in ROLLUPS.values()) and not METRICS.issubset(rows[0]):
        raise ContractError(f"{table}: missing usage metrics")
    return rows


def box_lines(row: Row, field: str, box: Row) -> list[Row]:
    category = YARDS[field][0]
    return [
        dict(zip(group["labels"], athlete["stats"], strict=True))
        for team in box["players"] if str(team["team"]["id"]) == str(row["pos_team_id"])
        for group in team["statistics"] if group["name"] == category
        for athlete in group["athletes"] if str(athlete["athlete"]["id"]) == str(row["player_id"])
    ]


def check_credit(row: Row, field: str, box: Row) -> None:
    _, label, count = YARDS[field]
    lines = box_lines(row, field, box)
    # SDK #1829 requires an exact line. A kneel-count mismatch cannot authorize a correction.
    if (not row["player_id"] or len(lines) != 1 or int(lines[0]["YDS"]) != row[field]
            or int(lines[0][label]) != row[count]):
        raise ContractError(f"{field}: no unique matching box score credit")


def game_index(rows: list[Row], board: str, year: int, schedule: set[str]) -> Rows:
    games = defaultdict(list)
    for row in rows:
        if "games" in row and (type(row["games"]) is not int or row["games"] != 1):
            raise ContractError("invalid per-game count")
        games[str(row["game_id"])].append(row)
    # A block, kick, punt or return may not occur in every game. These
    # outputs still need identical keys across cuts and a known game ID.
    sparse = board in {"usage_st_blocks", "usage_st_kickers", "usage_st_punters", "usage_st_returners"}
    if not games.keys() <= schedule or (not sparse and games.keys() != schedule):
        raise ContractError("game set differs from frozen summaries")
    # Per-game dimensions use the same ID and unassigned-name rules as season boards.
    return {
        (game, *key): original
        for game, group in games.items()
        for key, original in zip(index([dict(r, games=1) for r in group], board, year), group, strict=True)
    }


def unchanged(a: object, b: object) -> bool:
    return type(a) is type(b) and a == b and (not isinstance(a, float) or math.isfinite(a))


def changes(table: str, prior: Rows, candidate: Rows, yardage: bool, report: Row) -> list[tuple[Row, str, int]]:
    if prior.keys() != candidate.keys():
        raise ContractError(f"{table}: identity drift")
    fields: Counter[str] = Counter()
    peaks: dict[str, float] = {}
    evidence: dict[str, Row] = {}
    edits = []
    for key, old in prior.items():
        new = candidate[key]
        if old.keys() != new.keys():
            raise ContractError(f"{table}: column drift")
        for field, value in old.items():
            other = new[field]
            if unchanged(value, other):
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
                # Preserve a deterministic witness for every maximum, even when
                # multiple games tie or the producer rewrites a Parquet in a different order.
                if field not in peaks or abs(delta) > peaks[field] or (
                    abs(delta) == peaks[field] and key < evidence[field]["identity"]
                ):
                    peaks[field] = abs(delta)
                    evidence[field] = {"identity": key, "before": value, "after": other}
            else:
                raise ContractError(f"{table}: unrelated change in {field}")
    report[table] = {"rows": len(prior), "changed": fields, "epa_max_abs": peaks, "epa_peak_rows": evidence}
    return edits


RATIOS = {
    "fd_td_rate": ("fd_or_td", "opportunities"),
    "explosive_rate": ("explosive_plays", "opportunities"),
    "success_rate": ("successful_plays", "opportunities"),
    "epa_per_opportunity": ("epa", "opportunities"),
    "epa_per_rush": ("rush_epa", "rushes"),
    "epa_per_target": ("target_epa", "targets"),
    "adot": ("air_yards", "air_yards_targets"),
    "rz_touchdown_rate": ("rz_touchdowns", "rz_touches"),
    "so_touchdown_rate": ("so_touchdowns", "so_touches"),
    "third_down_rate": ("third_down_conversions", "third_down_opportunities"),
    "target_share": ("targets", "team_targets"),
    "first_down_share": ("first_downs", "team_first_downs"),
    "touch_share": ("touches", "team_touches"),
    "rz_touch_share": ("rz_touches", "team_rz_touches"),
    "rz_target_share": ("rz_targets", "team_rz_targets"),
}
METRICS = {
    *YARDS, *RATIOS, *(field for pair in RATIOS.values() for field in pair),
    "third_down_expected", "third_down_over_expected", "touchdowns", "receptions",
    "rz_rushes", "rz_targets", "so_rushes", "so_targets",
}
DIMENSIONS = {"season", "pos_team_id", "pos_team", "player_id", "player_name", "position_group"}


def season_metrics(group: list[Row], fields: set[str]) -> Row:
    result: Row = {"games": len(group)}
    for field in fields - DIMENSIONS - RATIOS.keys() - {"games", "third_down_over_expected"}:
        values = [r[field] for r in group if r[field] is not None]
        if not values and field in {"air_yards", "air_yards_targets"}:
            result[field] = None
        else:
            result[field] = sum(values, 0.0) if field == "third_down_expected" else sum(values)
    for field in fields & RATIOS.keys():
        numerator, denominator = RATIOS[field]
        result[field] = result[numerator] / result[denominator] if result[denominator] else None
    if "third_down_over_expected" in fields:
        result["third_down_over_expected"] = result["third_down_conversions"] - result["third_down_expected"]
    return result


def reconcile(games: Rows, board: Rows, phases: dict[str, int]) -> None:
    groups = defaultdict(list)
    for (game, *identity), row in games.items():
        if row["season_type"] != phases[game]:
            raise ContractError("season type differs from frozen schedule")
        if phases[game] != 1:
            groups[tuple(identity)].append(row)
    if groups.keys() != board.keys():
        raise ContractError("season totals have different identities")
    for key, group in groups.items():
        expected = season_metrics(group, set(board[key]))
        for field, value in expected.items():
            if not same(value, board[key][field]):
                raise ContractError(f"season totals differ in {field}")


def rank_changes(prior: Rows, candidate: Rows) -> dict[str, list[Row]]:
    """Keep the affected players, including displaced teammates and ties on the qualified board."""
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
        result[field] = [
            {"identity": k, "before_rank": old[k], "after_rank": new[k],
             "before": prior[k][field], "after": candidate[k][field]}
            for k in sorted(old) if old[k] != new[k] or prior[k][field] != candidate[k][field]
        ]
    return result


def summary_hash(files: dict[str, Path]) -> str:
    return hashlib.sha256(b"".join(hashlib.sha256(files[k].read_bytes()).digest() for k in sorted(files))).hexdigest()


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


def table_inventory(prior: Rows, candidate: Rows) -> Row:
    """Describe every changed field on shared identities, even when the strict audit would stop."""
    removed = prior.keys() - candidate.keys()
    added = candidate.keys() - prior.keys()
    counts: Counter[str] = Counter()
    examples: Row = {}
    # Stable witnesses across Parquet row orders. Keep nonnumeric contents out of the report.
    for key in sorted(prior.keys() & candidate.keys()):
        old, new = prior[key], candidate[key]
        for field in old.keys() | new.keys():
            a, b = old.get(field), new.get(field)
            if field in old and field in new and unchanged(a, b):
                continue
            counts[field] += 1
            if field not in examples:
                example: Row = {"identity": key}
                if all(isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x) for x in (a, b)):
                    example.update(before=a, after=b)
                examples[field] = example
    return {
        "before": len(prior), "after": len(candidate), "removed": len(removed), "added": len(added),
        "first_removed": min(removed, default=None), "first_added": min(added, default=None),
        "changed": counts, "examples": examples,
    }


def audit(year: int, before: Path, after: Path, summaries: Path, *, inventory: bool = False) -> Row:
    if before.resolve() == after.resolve():
        raise ContractError("expected independent input directories")
    files = {p.name.removesuffix(".json.gz"): p for p in summaries.glob("*.json.gz")}
    if not files or any(not k.isdecimal() or p.name != f"{k}.json.gz" for k, p in files.items()):
        raise ContractError("expected game ID summaries")
    frozen = summary_hash(files)
    digests = {"before": fingerprint(before, year), "after": fingerprint(after, year)}
    tables: Row = {}
    boards: dict[str, tuple[Rows, Rows]] = {}
    for table in BOARDS:
        prior = index(read_table(before, table, year, digests["before"]), table, year)
        candidate = index(read_table(after, table, year, digests["after"]), table, year)
        if inventory:
            tables[table] = table_inventory(prior, candidate)
            continue
        changes(table, prior, candidate, table in ROLLUPS.values(), tables)
        if table in ROLLUPS.values():
            boards[table] = prior, candidate

    games: dict[str, tuple[Rows, Rows]] = {}
    group_delta: Counter[tuple[str, str, str, str]] = Counter()
    player_edits = defaultdict(list)
    for table, board in GAME_TABLES.items():
        prior = game_index(read_table(before, table, year, digests["before"]), board, year, set(files))
        candidate = game_index(read_table(after, table, year, digests["after"]), board, year, set(files))
        if inventory:
            tables[table] = table_inventory(prior, candidate)
            if table == "adv_team_usage":
                tables[table]["completion_review"] = completion_inventory(year, files, frozen, prior, candidate)
            continue
        edits = changes(table, prior, candidate, table in ROLLUPS, tables)
        if table not in ROLLUPS:
            continue
        games[table] = prior, candidate
        for row, field, delta in edits:
            game = str(row["game_id"])
            group_delta[game, str(row["pos_team_id"]), row["position_group"], field] += (
                delta if board == "usage_players" else -delta
            )
            if board == "usage_players":
                player_edits[game].append((row, field))

    def verify_inputs(digest: str) -> None:
        if fingerprint(before, year) != digests["before"] or fingerprint(after, year) != digests["after"]:
            raise ContractError("input changed during audit")
        if set(files.values()) != set(summaries.glob("*.json.gz")) or frozen != digest or summary_hash(files) != digest:
            raise ContractError("summaries changed during audit")

    if inventory:
        # No rollup, ranking or gamebook verdict is possible on unverified credits.
        verify_inputs(frozen)
        return {"season": year, "diagnostic_only": True, "tables": tables, "sha256": digests,
                "summary_files": len(files), "summaries_sha256": frozen}

    phases, credits, changed_games, digest = check_summaries(year, files, player_edits)
    for table, board in ROLLUPS.items():
        prior, candidate = games[table]
        reconcile(prior, boards[board][0], phases)
        reconcile(candidate, boards[board][1], phases)

    if any(group_delta.values()):
        raise ContractError("position group deltas disagree with player credits")
    if not credits:
        raise ContractError("no yardage corrections to verify")
    verify_inputs(digest)
    moved = rank_changes(*boards["usage_players"])
    return {
        "season": year, "games": len(files), "changed_games": changed_games, "verified_credits": credits,
        "qualified": sum(r["opportunities"] >= MIN_OPPORTUNITIES for r in boards["usage_players"][1].values()),
        "qualified_rank_changes": {
            field: sum(row["before_rank"] != row["after_rank"] for row in rows) for field, rows in moved.items()
        },
        "qualified_value_changes": {
            field: sum(row["before"] != row["after"] for row in rows) for field, rows in moved.items()
        },
        "qualified_rank_rows": moved,
        "epa_review_required": any(t["epa_max_abs"] for t in tables.values()), "tables": tables,
        "sha256": digests, "summaries_sha256": digest,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("year", type=int)
    for name in ("before", "after", "summaries"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--inventory", action="store_true", help="inspect all tables without grading, always exits nonzero")
    args = parser.parse_args()
    try:
        report = audit(args.year, args.before, args.after, args.summaries, inventory=args.inventory)
    except ContractError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError, IndexError, EOFError, zlib.error, pl.exceptions.PolarsError):
        print("invalid frozen input", file=sys.stderr)
        return 1
    print(json.dumps(report, sort_keys=True, indent=2))
    return 2 if args.inventory or report["epa_review_required"] else 0


if __name__ == "__main__":
    sys.exit(main())
