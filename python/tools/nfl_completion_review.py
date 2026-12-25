"""Compare both frozen NFL cuts with ESPN passing and receiving totals, without changing a release."""

from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import zlib

from tools.nfl_usage import ContractError, Row


def box_completions(box: Row, team: str) -> int | None:
    """Require the team passing line and both player-section totals to agree."""
    try:
        team_row, = [r for r in box["teams"] if str(r["team"]["id"]) == team]
        players, = [r for r in box["players"] if str(r["team"]["id"]) == team]
        attempts, = [s["displayValue"] for s in team_row["statistics"] if s["name"] == "completionAttempts"]
        passing, = [s for s in players["statistics"] if s["name"] == "passing"]
        receiving, = [s for s in players["statistics"] if s["name"] == "receiving"]
        if any(not isinstance(section[field], list) for section in (passing, receiving)
               for field in ("labels", "totals")):
            return None
        if (not isinstance(attempts, str) or not re.fullmatch("[0-9]+/[0-9]+", attempts)
                or passing["labels"][0] != "C/ATT" or passing["totals"][0] != attempts
                or receiving["labels"][0] != "REC"):
            return None
        complete, thrown = attempts.split("/")
        if receiving["totals"][0] != complete or int(complete) > int(thrown):
            return None
        return int(complete)
    except (IndexError, KeyError, TypeError, ValueError):
        return None


def summary_evidence(raw: bytes, game: str, year: int) -> tuple[int | None, set[str], Row]:
    """Use verified participants even if both builds omitted the same team."""
    try:
        summary = json.loads(gzip.decompress(raw))
        header = summary["header"]
        competition, = header["competitions"]
        phase = header["season"]["type"]
        ids = [str(c["team"]["id"]) for c in competition["competitors"]]
        if (str(header["id"]) != game or str(competition["id"]) != game or header["season"]["year"] != year
                or type(phase) is not int or phase not in (1, 2, 3)
                or competition["status"]["type"]["completed"] is not True
                or len(ids) != 2 or len(set(ids)) != 2 or any(not i.isdecimal() or int(i) < 1 for i in ids)):
            raise ValueError
        return phase, set(ids), summary.get("boxscore", {})
    except (EOFError, KeyError, TypeError, ValueError, gzip.BadGzipFile, zlib.error):
        return None, set(), {}


def completion_inventory(
    year: int, files: dict[str, Path], frozen: str,
    before: dict[tuple[str, ...], Row], after: dict[tuple[str, ...], Row],
) -> Row:
    """Include unchanged discrepancies and separate preseason from qualifying games."""
    teams: dict[str, set[str]] = defaultdict(set)
    for game, team in before.keys() | after.keys():
        teams[game].add(team)
    review = []
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    digest = hashlib.sha256()
    for game, path in sorted(files.items()):
        raw = path.read_bytes()
        digest.update(hashlib.sha256(raw).digest())
        phase, participants, box = summary_evidence(raw, game, year)
        bucket = {1: "preseason", 2: "regular", 3: "postseason"}.get(phase, "unknown")
        for team in sorted(teams[game] | participants):
            old, new = before.get((game, team), {}), after.get((game, team), {})
            a, b = old.get("completions"), new.get("completions")
            expected = box_completions(box, team) if team in participants else None
            phases = old.get("season_type"), new.get("season_type")
            if (expected is None or any(type(v) is not int or v < 0 for v in (a, b))
                    or any(type(p) is not int or p != phase for p in phases)):
                state = "unavailable"
            elif a == b == expected:
                state = "both_match"
            elif b == expected:
                state = "candidate_only"
            elif a == expected:
                state = "baseline_only"
            else:
                state = "neither_matches"
            counts[bucket][state] += 1
            if state != "both_match":
                review.append({"game": game, "team": team, "phase": bucket, "state": state, "box": expected,
                               "before": a if type(a) is int else None, "after": b if type(b) is int else None})
    if digest.hexdigest() != frozen:
        raise ContractError("summaries changed during completion review")
    return {"by_phase": counts, "review": review}
