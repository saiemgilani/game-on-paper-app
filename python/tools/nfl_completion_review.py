"""Compare both frozen NFL cuts with ESPN passing and receiving totals, without changing a release."""

from collections import Counter, defaultdict
import gzip
import hashlib
import json
from pathlib import Path
import re
import zlib

from tools.nfl_credit_replay import credit_replay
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
        return phase, set(ids), summary
    except (EOFError, KeyError, TypeError, ValueError, gzip.BadGzipFile, zlib.error):
        return None, set(), {}


def receiver_review(
    summary: Row, team: str, participants: set[str], expected: int, candidate: int,
) -> Row | None:
    """Locate disputed credits without choosing a scoring rule or changing the totals."""
    try:
        players, = [r for r in summary["boxscore"]["players"] if str(r["team"]["id"]) == team]
        section, = [s for s in players["statistics"] if s["name"] == "receiving"]
        credits: dict[str, int] = {}
        for player in section["athletes"]:
            pid = player["athlete"]["id"]
            rec = player["stats"][0]
            if (not isinstance(pid, str) or not re.fullmatch(r"[1-9][0-9]*", pid) or pid in credits
                    or not isinstance(player["stats"], list) or not re.fullmatch(r"[0-9]+", rec)):
                return None
            credits[pid] = int(rec)
        if sum(credits.values()) != expected or not summary["plays"]:
            return None
        completions: dict[str, list[int]] = defaultdict(list)
        other: dict[str, list[int]] = defaultdict(list)
        seen: set[int] = set()
        for play in summary["plays"]:
            # Event IDs are game-wide, even for untargeted plays and the other possession.
            event = play["id"]
            if type(event) is not int or event <= 0 or event in seen:
                return None
            seen.add(event)
            receiver = play["receiver_player_id"]
            if receiver is None and play["completion"] is False:
                continue
            possession = play["start.team.id"]
            if type(possession) is not int or str(possession) not in participants:
                return None
            if str(possession) != team:
                continue
            if type(receiver) is not int or receiver <= 0 or type(play["completion"]) is not bool:
                return None
            target = completions if play["completion"] else other
            target[str(receiver)].append(event)
    except (IndexError, KeyError, TypeError, ValueError):
        return None
    if not completions and not other and (expected or candidate):
        return None
    counted = sum(map(len, completions.values()))
    return {
        "summary_completions": counted, "agrees_with_candidate": counted == candidate,
        "differences": [
            {"player_id": pid, "box_receptions": credits.get(pid, 0),
             "completion_ids": sorted(completions[pid]), "other_target_ids": sorted(other[pid])}
            for pid in sorted(credits.keys() | completions.keys()) if credits.get(pid, 0) != len(completions[pid])
        ],
    }


def completion_inventory(
    year: int, files: dict[str, Path], frozen: str,
    before: dict[tuple[str, ...], Row], after: dict[tuple[str, ...], Row],
) -> Row:
    """Include unchanged discrepancies and separate preseason from qualifying games."""
    teams: dict[str, set[str]] = defaultdict(set)
    for game, team in before.keys() | after.keys():
        teams[game].add(team)
    review: list[Row] = []
    counts: dict[str, Counter[str]] = defaultdict(Counter)
    digest = hashlib.sha256()
    for game, path in sorted(files.items()):
        raw = path.read_bytes()
        digest.update(hashlib.sha256(raw).digest())
        phase, participants, summary = summary_evidence(raw, game, year)
        box = summary.get("boxscore", {})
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
                if state in {"neither_matches", "baseline_only"} and expected is not None and type(b) is int:
                    receivers = receiver_review(summary, team, participants, expected, b)
                    review[-1]["receivers"] = receivers
                    if receivers is not None:
                        review[-1]["hypothesis"] = credit_replay(summary, team, receivers)
    if digest.hexdigest() != frozen:
        raise ContractError("summaries changed during completion review")
    return {"by_phase": counts, "review": review}
