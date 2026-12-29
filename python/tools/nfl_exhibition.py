"""Reconcile the 2013 NFL exhibition separately from the weekly passer archive."""

from collections import defaultdict

import polars as pl

from tools.cfb_coverage import read_digest
from tools.football_release import PASSING
from tools.nfl_usage import ContractError, Row

GAME = 340126035
FIELDS = [
    "game_id",
    "id",
    "game_play_number",
    "drive.id",
    "pos_team_id",
    "drive.team.abbreviation",
    "start.yardsToEndzone",
    "end.yardsToEndzone",
    "pass_attempt",
    "completion",
    "pass_td",
    "int",
    "passer_player_name",
    "receiver_player_name",
    "yds_receiving",
]
SOURCE = "2d077f880d019caee9dc8efa5f365cca97aabf23ede4b94a1d518cb45be98227"


ROSTER = "9e1a3038b08becc8bebc6a32617a291a5d092b22e51e24f0ef135b8d3e3fd6ac"


def _credits(pbp: pl.DataFrame) -> tuple[dict[str, list[Row]], dict[str, list[Row]]]:
    plays = (
        pbp.filter(pl.col("game_id") == GAME)
        .select(FIELDS)
        .sort("game_play_number")
        .to_dicts()
    )
    if read_digest(plays) != SOURCE:
        raise ContractError("unexpected exhibition source")
    attempts: dict[str, list[Row]] = defaultdict(list)
    catches: dict[str, list[Row]] = defaultdict(list)
    for index, play in enumerate(plays):
        if not play["pass_attempt"]:
            continue
        play["original_yards"] = play["yds_receiving"]
        # The interception's direction was parsed into the passer name.
        if play["id"] == 3401260350049:
            play["passer_player_name"] = "D.Brees"
        if play["id"] == 3401260350191:
            following = plays[index + 1]
            # The NFL Record & Fact Book independently reports a 24-yard
            # Smith-to-Gordon gain from Rice's own 42 on the first snap.
            if (
                following["drive.id"] != play["drive.id"]
                or following["pos_team_id"] != play["pos_team_id"]
            ):
                raise ContractError("discontinuous exhibition drive")
            if (
                play["passer_player_name"],
                play["receiver_player_name"],
                play["start.yardsToEndzone"],
                following["start.yardsToEndzone"],
            ) != ("A.Smith", "Josh Gordon", 58, 34):
                raise ContractError("drive differs from the NFL Pro Bowl summary")
            play["yds_receiving"] = 24
        attempts[play["passer_player_name"]].append(play)
        if play["completion"]:
            catches[play["receiver_player_name"]].append(play)

    return attempts, catches


def replay(pbp: pl.DataFrame, summary: Row, passing: pl.DataFrame) -> pl.DataFrame:
    """Propose team and yardage attribution only on the reviewed 167-play cut."""
    # Bind names to IDs for the entire box, including the zero-catch receiver.
    roster = [
        {
            "box": team["team"]["id"],
            "kind": stat["name"],
            "athlete": player["athlete"]["id"],
            "name": player["athlete"]["displayName"],
        }
        for team in summary["boxscore"]["players"]
        for stat in team["statistics"]
        if stat["name"] in ("passing", "receiving")
        for player in stat["athletes"]
    ]
    if str(summary["header"]["id"]) != str(GAME) or read_digest(roster) != ROSTER:
        raise ContractError("unexpected exhibition roster")
    attempts, catches = _credits(pbp)
    original = {
        r["athlete_id"]: r for r in passing.filter(pl.col("game_id") == GAME).to_dicts()
    }
    result = []
    for team in summary["boxscore"]["players"]:
        box = int(team["team"]["id"])
        # In this particular ESPN box the passing and receiving rosters are
        # under the opposite team's heading. Require drive evidence throughout.
        drive = {35: 36, 36: 35}[box]
        for stat in team["statistics"]:
            if stat["name"] not in ("passing", "receiving"):
                continue
            labels = stat["labels"]
            if len(labels) != len(set(labels)):
                raise ContractError("duplicate exhibition stat label")
            for player in stat["athletes"]:
                name = player["athlete"]["displayName"]
                line = dict(zip(labels, player["stats"], strict=True))
                if stat["name"] == "passing":
                    first, last = name.split()
                    rows = attempts.pop(first[0] + "." + last, [])
                    athlete = int(player["athlete"]["id"])
                    source = original.pop(athlete, None)
                    if (
                        not source
                        or source["team_id"] != box
                        or [source[k] for k in PASSING]
                        != [line[k] for k in ("C/ATT", "YDS", "TD", "INT", "RTG")]
                    ):
                        raise ContractError("exhibition archive differs from summary")
                    if (sum(p["completion"] for p in rows), len(rows)) != tuple(
                        map(int, line["C/ATT"].split("/"))
                    ) or sum(p["int"] for p in rows) != int(line["INT"]):
                        raise ContractError("exhibition passing counts disagree")
                    result.append(
                        {
                            "game_id": GAME,
                            "athlete_id": athlete,
                            "box_team_id": box,
                            "drive_team_id": drive,
                            "completions": sum(p["completion"] for p in rows),
                            "attempts": len(rows),
                            "touchdowns": sum(p["pass_td"] for p in rows),
                            "interceptions": sum(p["int"] for p in rows),
                            "play_yards_before_spot_review": sum(
                                p["original_yards"] for p in rows
                            ),
                            "yards": sum(p["yds_receiving"] for p in rows),
                        }
                    )
                else:
                    rows = catches.pop(name, [])
                    if len(rows) != int(line["REC"]) or max(
                        (p["yds_receiving"] for p in rows), default=0
                    ) != int(line["LONG"]):
                        raise ContractError("exhibition receiving counts disagree")
                if any(
                    p["pos_team_id"] != drive
                    or p["drive.team.abbreviation"] != {36: "RIC", 35: "SAN"}[drive]
                    for p in rows
                ):
                    raise ContractError("exhibition team attribution disagrees")
                if sum(p["yds_receiving"] for p in rows) != int(line["YDS"]) or sum(
                    p["pass_td"] for p in rows
                ) != int(line["TD"]):
                    raise ContractError("exhibition yards or touchdowns disagree")
    if original or attempts or catches or len(result) != 6:
        raise ContractError("incomplete exhibition roster")
    return pl.DataFrame(result).sort("athlete_id")
