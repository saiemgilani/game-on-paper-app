"""Replay individual completion disputes in memory. No statistical attribution is authoritative here."""

import re
from typing import Any

from tools.nfl_usage import Row


def _integer(value: Any) -> int:
    if type(value) is not int:
        raise ValueError("missing play statistic")
    return value


def _line(values: list[str]) -> tuple[int, int]:
    if not isinstance(values, list):
        raise ValueError("missing count and yardage")
    count, yards = values[:2]
    if not re.fullmatch(r"[0-9]+", count) or not re.fullmatch(r"-?[0-9]+", yards):
        raise ValueError("invalid box line")
    return int(count), int(yards)


def _passer_matches(passing: Row, offense: list[Row], passer: int, delta: int) -> bool:
    """A second passer can hide a misattribution in the team C/ATT total."""
    if passer <= 0 or passing["labels"][0] != "C/ATT":
        return False
    stats, = [a["stats"] for a in passing["athletes"] if a["athlete"]["id"] == str(passer)]
    if not isinstance(stats, list):
        return False
    attempts = [p for p in offense if p["pass_attempt"] and _integer(p["passer_player_id"]) == passer]
    completions = sum(p["completion"] for p in attempts)
    return stats[0] == f"{completions + delta}/{len(attempts) + delta}"


def _explain(play: Row, following: Row | None, delta: int, yards: int) -> Row | None:
    if delta == 1:
        if (play["type.text"] == "Fumble Recovery (Own)" and play["scoringPlay"] is True
                and _integer(play["fumble_recovered_player_id"]) == play["receiver_player_id"]
                and _integer(play["statYardage"]) == yards and re.search(rf"\b{yards} Yd pass from\b", play["text"])):
            return {"reason": "scoring pass with own fumble recovery"}
    elif (isinstance(play["text"], str) and "Illegal Forward Pass" in play["text"] and "TOUCHDOWN NULLIFIED" in play["text"]
          and "declined" not in play["text"].lower() and "no play" not in play["text"].lower()
          and play["scoringPlay"] is False and play["rush"] is False
          and _integer(play["passer_player_id"]) == _integer(play["rusher_player_id"]) > 0
          and _integer(play["yds_penalty"]) > 0
          and _integer(play["end.yardsToEndzone"]) == _integer(play["start.yardsToEndzone"]) - yards + play["yds_penalty"]):
        return {"reason": "nullified illegal forward pass", "rusher": play["rusher_player_id"]}
    elif (following and play["clock.displayValue"] == "0:00" and following["clock.displayValue"] == "15:00"
          and _integer(play["period.number"]) in (1, 3) and following["period.number"] == play["period.number"] + 1
          and play["scoringPlay"] is False and _integer(play["end.yardsToEndzone"]) == _integer(play["start.yardsToEndzone"]) - yards
          and all(_integer(play[key]) == _integer(following[key]) for key in
                  ("start.team.id", "start.down", "start.distance", "start.yardsToEndzone"))):
        return {"reason": "next quarter repeats pre-snap state", "following_play": following["id"]}
    return None


def credit_replay(summary: Row, team: str, review: Row) -> Row | None:
    """Require one explanatory play and exact receiving, attempts and rushing totals."""
    try:
        if not review["agrees_with_candidate"] or len(review["differences"]) != 1:
            return None
        dispute = review["differences"][0]
        player = dispute["player_id"]
        delta = dispute["box_receptions"] - len(dispute["completion_ids"])
        if abs(delta) != 1:
            return None
        sections, = [r["statistics"] for r in summary["boxscore"]["players"] if str(r["team"]["id"]) == team]
        receiving, = [s for s in sections if s["name"] == "receiving"]
        passing, = [s for s in sections if s["name"] == "passing"]
        rushing, = [s for s in sections if s["name"] == "rushing"]
        if receiving["labels"][:2] != ["REC", "YDS"] or rushing["labels"][:2] != ["CAR", "YDS"]:
            return None
        receiver, = [_line(a["stats"]) for a in receiving["athletes"] if a["athlete"]["id"] == player]
        plays = sorted(summary["plays"], key=lambda r: _integer(r["game_play_number"]))
        if len({p["game_play_number"] for p in plays}) != len(plays):
            return None
        offense = [p for p in plays if str(p["start.team.id"]) == team]
        if any(type(p[k]) is not bool for p in offense for k in ("pass_attempt", "rush", "completion")):
            return None
        caught = [p for p in offense if p["completion"]]
        catches = [p for p in caught if str(p["receiver_player_id"]) == player]
        gained = sum(_integer(p["yds_receiving"]) for p in catches)
        yards = delta * (receiver[1] - gained)
        attempts = sum(p["pass_attempt"] for p in offense)
        team_yards = sum(_integer(p["yds_receiving"]) for p in caught)
        if (yards <= 0 or (len(catches) + delta, gained + delta * yards) != receiver
                or _line(receiving["totals"]) != (len(caught) + delta, team_yards + delta * yards)
                or passing["totals"][0] != f"{len(caught) + delta}/{attempts + delta}"):
            return None
        options = []
        for i, play in enumerate(plays):
            if (str(play["receiver_player_id"]) != player or str(play["start.team.id"]) != team
                    or play["completion"] != (delta < 0) or play["pass_attempt"] != play["completion"]
                    or (delta < 0 and play["yds_receiving"] != yards)):
                continue
            evidence = _explain(play, plays[i + 1] if i + 1 < len(plays) else None, delta, yards)
            if evidence:
                options.append({"play": play["id"], "passer": _integer(play["passer_player_id"]), **evidence})
        option, = options
        if not _passer_matches(passing, offense, option["passer"], delta):
            return None
        rushes = [p for p in offense if p["rush"]]
        add_rush = int("rusher" in option)
        rushing_yards = sum(_integer(p["yds_rushed"]) for p in rushes)
        if _line(rushing["totals"]) != (len(rushes) + add_rush, rushing_yards + add_rush * yards):
            return None
        if add_rush:
            back = option["rusher"]
            line, = [_line(a["stats"]) for a in rushing["athletes"] if a["athlete"]["id"] == str(back)]
            carries = [p for p in rushes if p["rusher_player_id"] == back]
            if line != (len(carries) + 1, sum(_integer(p["yds_rushed"]) for p in carries) + yards):
                return None
        return {**option, "receiver": player, "attempts_delta": delta, "completions_delta": delta,
                "receiving_yards_delta": delta * yards, "carries_delta": add_rush, "rush_yards_delta": add_rush * yards}
    except (IndexError, KeyError, TypeError, ValueError):
        return None
