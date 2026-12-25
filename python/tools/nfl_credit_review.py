"""Read-only triage after a failed frozen NFL rebuild. Never a publication gate."""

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

from tools.nfl_rebuild import YARDS, box_lines, game_index, summary_hash, table_path
from tools.nfl_usage import ContractError, Row


def credit(row: Row, field: str, summary: Row) -> Row:
    category, label, count = YARDS[field]
    pid = row["player_id"]
    observed = [row[count], row[field]]
    if type(observed[0]) is not int or observed[0] < 0 or type(observed[1]) not in (float, int) or not (
        math.isfinite(observed[1]) and int(observed[1]) == observed[1]
    ):
        raise ContractError("invalid usage line")
    result: Row = {"game": row["game_id"], "team": row["pos_team_id"], "player": pid,
                   "category": category, "candidate": observed}
    lines = box_lines(row, field, summary["boxscore"]) if pid else []
    if len(lines) != 1:
        return dict(result, state="ambiguous" if lines else "no-individual-line")
    line = lines[0]
    expected = [int(line[label]), int(line["YDS"])]
    result["box"] = expected
    if observed == expected:
        return dict(result, state="exact")
    if category == "rushing":
        kneels = [p.get("yds_rushed") for p in summary["plays"] if p.get("kneel_down") is True
                  and str(p.get("pos_team")) == str(row["pos_team_id"])
                  and str(p.get("rusher_player_id")) == str(pid)]
        if kneels and all(type(y) is int for y in kneels) and (
            [observed[0] + len(kneels), observed[1] + sum(kneels)] == expected
        ):
            return dict(result, state="kneel-difference")
    return dict(result, state="conflict")


def diagnose(year: int, before: Path, after: Path, summaries: Path) -> Row:
    files = {p.name.removesuffix(".json.gz"): p for p in summaries.glob("*.json.gz")}
    if not files or any(not k.isdecimal() for k in files):
        raise ContractError("expected frozen game summaries")
    paths = [table_path(root, "adv_player_usage", year) for root in (before, after)]
    if paths[0].samefile(paths[1]):
        raise ContractError("expected independent input files")
    frozen = summary_hash(files)
    blobs = [p.read_bytes() for p in paths]
    old, new = [game_index(pl.read_parquet(blob).to_dicts(), "usage_players", year, set(files))
                for blob in blobs]
    edits: dict[str, list[tuple[Row, str]]] = defaultdict(list)
    phases: dict[str, set[int]] = defaultdict(set)
    totals: list[dict[tuple[str, str], int]] = []
    for cut in (old, new):
        teams: dict[tuple[str, str], int] = {}
        for key, row in cut.items():
            phases[key[0]].add(row["season_type"])
            team = (key[0], str(row["pos_team_id"]))
            touches = row["team_touches"]
            if type(touches) is not int or touches < 0 or teams.setdefault(team, touches) != touches:
                raise ContractError("invalid team touches")
        totals.append(teams)
    left, right = totals
    denominators = [{"game": g, "team": t, "before": left.get((g, t)), "after": right.get((g, t))}
                    for g, t in sorted(left.keys() | right.keys()) if left.get((g, t)) != right.get((g, t))]
    type_changes = []
    for key, row in new.items():
        prior = old.get(key)
        if prior and prior["season_type"] != row["season_type"]:
            raise ContractError("season phase changed between cuts")
        for field, (_, _, count) in YARDS.items():
            drift = [k for k in (count, field) if prior and type(row[k]) is not type(prior[k])]
            if drift:
                type_changes.append({"identity": key, "fields": drift})
            if drift or (row[count], row[field]) != ((prior[count], prior[field]) if prior else (0, 0)):
                edits[key[0]].append((row, field))
    lines = []
    overlaps = []
    for game, path in sorted(files.items()):
        summary = json.loads(gzip.decompress(path.read_bytes()))
        header = summary["header"]
        if (str(header["id"]) != game or header["season"]["year"] != year
                or header["season"]["type"] not in (1, 2, 3)
                or header["competitions"][0]["status"]["type"]["completed"] is not True):
            raise ContractError("wrong or incomplete game")
        if phases[game] != {header["season"]["type"]}:
            raise ContractError("season phase mismatch")
        if not isinstance(summary["plays"], list) or not all(isinstance(p, dict) for p in summary["plays"]):
            raise ContractError("invalid play")
        for row, field in edits[game]:
            lines.append(credit(row, field, summary))
        for play in summary["plays"]:
            if play.get("sack") is True and play.get("pass_attempt") is True:
                overlaps.append({"game": game, "play": play["id"]})
    if (any(p.read_bytes() != data for p, data in zip(paths, blobs, strict=True))
            or set(files.values()) != set(summaries.glob("*.json.gz")) or summary_hash(files) != frozen):
        raise ContractError("input changed during triage")
    return {"diagnostic_only": True, "season": year, "games": len(files),
            "added": len(new.keys() - old.keys()), "removed": len(old.keys() - new.keys()),
            "added_keys": sorted(new.keys() - old.keys()), "removed_keys": sorted(old.keys() - new.keys()),
            "team_touch_edits": denominators, "type_changes": type_changes,
            "team_touch_changes": len(denominators), "sack_attempts": overlaps,
            "credits": dict(Counter(line["state"] for line in lines)),
            "review": [line for line in lines if line["state"] != "exact"],
            "summaries_sha256": frozen, "usage_sha256": [hashlib.sha256(b).hexdigest() for b in blobs]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("year", type=int)
    for name in ("before", "after", "summaries"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    try:
        report = diagnose(args.year, args.before, args.after, args.summaries)
        print(json.dumps(report, sort_keys=True, allow_nan=False))
    except (OSError, ValueError, TypeError, KeyError, IndexError, EOFError, zlib.error, pl.exceptions.PolarsError, ContractError):
        print("invalid frozen input", file=sys.stderr)
        return 1
    return 2  # Operators must still review the original failing gate.


if __name__ == "__main__":
    sys.exit(main())
