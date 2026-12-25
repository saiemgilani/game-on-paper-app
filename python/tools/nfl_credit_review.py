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

from tools.nfl_rebuild import YARDS, Rows, box_lines, game_index, summary_hash, table_path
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


def gamebook_review(line: Row, summary: Row) -> Row:
    """Find plays worth checking, without choosing a canonical event or assigning credit."""
    rush = line["category"] == "rushing"
    flag, player, yards = (("rush", "rusher_player_id", "yds_rushed") if rush
                           else ("completion", "receiver_player_id", "yds_receiving"))
    plays = [p for p in summary["plays"] if p.get(flag) is True
             and str(p.get(player)) == str(line["player"]) and str(p.get("pos_team")) == str(line["team"])]
    if any(type(p.get(yards)) is not int for p in plays):
        return {"state": "missing-play-yards"}
    totals = [len(plays), sum(p[yards] for p in plays)]
    if any(not str(p.get("id")).isdecimal() for p in plays):
        return {"state": "missing-play-id"}
    ids = {str(p["id"]): p[yards] for p in plays}
    if totals != line["candidate"] or len(ids) != len(plays):
        return {"state": "play-line-mismatch", "totals": totals}

    counts, gain = (expected - observed for expected, observed in zip(line["box"], totals, strict=True))
    seen: set[str] = set()
    findings = []
    drives = summary.get("drives")
    if not plays or not isinstance(drives, dict) or not isinstance(drives.get("previous"), list):
        return {"state": "missing-drive"}
    for drive in drives["previous"]:
        if not isinstance(drive, dict) or not isinstance(drive.get("plays"), list):
            return {"state": "missing-drive"}
        for i, snap in enumerate(drive["plays"]):
            if not isinstance(snap, dict) or not str(snap.get("id")).isdecimal():
                return {"state": "missing-play-id"}
            key = str(snap["id"])
            if key not in ids:
                continue
            if not str(drive.get("id")).isdecimal() or not isinstance(snap.get("start"), dict):
                return {"state": "missing-drive"}
            if key in seen or str((snap["start"].get("team") or {}).get("id")) != str(line["team"]):
                return {"state": "ambiguous-drive"}
            seen.add(key)
            previous = drive["plays"][i - 1] if i else None
            entry = {"drive": drive["id"], "play": key, "credited": ids[key]}
            if counts == 0 and snap.get("statYardage") == ids[key] + gain:
                findings.append(dict(entry, check="stat-yardage", stat=snap["statYardage"]))
            if previous is None:
                continue
            # Compare adjacent snaps in this drive only. Penalties and replay
            # can account for discontinuities, even if the arithmetic fits.
            prior = str(previous["id"])
            if (counts == -1 and ids.get(prior) == ids[key] == -gain
                    and all(previous.get(k) == snap.get(k) is not None for k in ("period", "clock", "start", "end"))):
                findings.append(dict(entry, check="repeated-snap", previous=prior))
            if not isinstance(previous.get("end"), dict):
                return {"state": "missing-drive"}
            end, start = previous["end"], snap["start"]
            a, b = end.get("yardsToEndzone"), start.get("yardsToEndzone")
            if (counts == 0 and type(a) is int and type(b) is int and a - b == gain
                    and str(end.get("team", {}).get("id")) == str(line["team"])
                    and end.get("down") == start.get("down") is not None):
                findings.append(dict(entry, check="spot-change", previous=prior,
                                     previous_to_endzone=a, start_to_endzone=b))
    if seen != ids.keys():
        return {"state": "missing-drive"}
    return {"state": "review", "totals": totals, "box_delta": [counts, gain], "findings": findings}


def touch_review(before: Rows, after: Rows) -> list[Row]:
    """Trace denominator drift to changes in individual rushes and receptions."""
    teams: dict[tuple[str, str], list[Row]] = defaultdict(list)
    totals: list[dict[tuple[str, str], int]] = []
    by_player: list[dict[tuple[str, ...], tuple[int, int, int]]] = []
    for cut in (before, after):
        team_totals: dict[tuple[str, str], int] = {}
        players = {}
        for key, row in cut.items():
            team = (key[0], str(row["pos_team_id"]))
            touches = row["team_touches"]
            if type(touches) is not int or touches < 0 or team_totals.setdefault(team, touches) != touches:
                raise ContractError("invalid team touches")
            counts = (row["rushes"], row["receptions"], row["touches"])
            if any(type(value) is not int or value < 0 for value in counts) or sum(counts[:2]) != counts[2]:
                raise ContractError("invalid player touches")
            players[key] = counts
        totals.append(team_totals)
        by_player.append(players)
    old, new = by_player
    for key in sorted(old.keys() | new.keys()):
        prior, current = old.get(key), new.get(key)
        if prior == current:
            continue
        team = (key[0], str((after.get(key) or before[key])["pos_team_id"]))
        teams[team].append({"identity": key, "before": prior, "after": current})
    left, right = totals
    report = []
    for team in sorted(left.keys() | right.keys()):
        if left.get(team) == right.get(team):
            continue
        delta = sum((item["after"][2] if item["after"] else 0) - (item["before"][2] if item["before"] else 0)
                    for item in teams[team])
        residual = right[team] - left[team] - delta if team in left and team in right else None
        report.append({"game": team[0], "team": team[1], "before": left.get(team), "after": right.get(team),
                       "player_delta": delta, "unexplained_delta": residual, "players": teams[team]})
    return report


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
    denominators = touch_review(old, new)
    for cut in (old, new):
        for key, row in cut.items():
            phases[key[0]].add(row["season_type"])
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
            line = credit(row, field, summary)
            if line["state"] == "conflict":
                line["gamebook"] = gamebook_review(line, summary)
            lines.append(line)
        for play in summary["plays"]:
            if play.get("sack") is True and play.get("pass_attempt") is True:
                overlaps.append({"game": game, "play": play["id"]})
    if (any(p.read_bytes() != data for p, data in zip(paths, blobs, strict=True))
            or set(files.values()) != set(summaries.glob("*.json.gz")) or summary_hash(files) != frozen):
        raise ContractError("input changed during triage")
    return {"diagnostic_only": True, "season": year, "games": len(files),
            "added": len(new.keys() - old.keys()), "removed": len(old.keys() - new.keys()),
            "added_keys": sorted(new.keys() - old.keys()), "removed_keys": sorted(old.keys() - new.keys()),
            "touch_fields": ["rushes", "receptions", "touches"], "team_touch_edits": denominators, "type_changes": type_changes,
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
    except (OSError, ValueError, TypeError, AttributeError, KeyError, IndexError, EOFError, zlib.error, pl.exceptions.PolarsError, ContractError):
        print("invalid frozen input", file=sys.stderr)
        return 1
    return 2  # Operators must still review the original failing gate.


if __name__ == "__main__":
    sys.exit(main())
