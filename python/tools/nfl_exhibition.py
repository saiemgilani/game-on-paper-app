"""Reconcile the 2013 NFL exhibition separately from the weekly passer archive."""

from collections import Counter, defaultdict
from decimal import ROUND_HALF_UP, Decimal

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


TARGETS = "749a6c366c263194daa94bc6c9e3fd2bae00c9cc2fde3beb81f6942cded68bc2"
ROSTER = "9e1a3038b08becc8bebc6a32617a291a5d092b22e51e24f0ef135b8d3e3fd6ac"


# The Bears' recap gives Jeffery two catches for 22. Check each against
# the following spot, keeping the NFL summary's disputed 12 separate.
JEFFERY = {3401260350046, 3401260350194}
RECAP_YARDS = {3401260350191: 24, 3401260350194: 12}


def _check_spot(play: Row, following: Row) -> Row:
    """Resolve the reviewed catch from the next snap on the same drive."""
    if (
        following["drive.id"] != play["drive.id"]
        or following["pos_team_id"] != play["pos_team_id"]
    ):
        raise ContractError("discontinuous exhibition drive")
    start = play["start.yardsToEndzone"]
    next_spot = following["start.yardsToEndzone"]
    gain = start - next_spot
    recap = RECAP_YARDS.get(play["id"])
    if play["id"] in JEFFERY:
        if (
            play["receiver_player_name"] != "Alshon Jeffery"
            or play["end.yardsToEndzone"] != next_spot
            or play["yds_receiving"] != gain
        ):
            raise ContractError("Jeffery reception differs from the next snap")
    else:
        # The NFL summary corroborates Gordon's gain from Rice's 42.
        if (
            play["passer_player_name"],
            play["receiver_player_name"],
            start,
            gain,
        ) != ("A.Smith", "Josh Gordon", 58, recap):
            raise ContractError("drive differs from the NFL Pro Bowl summary")
        play["yds_receiving"] = gain
    return {
        "play_id": play["id"],
        "next_id": following["id"],
        "receiver": play["receiver_player_name"],
        "start_to_goal": start,
        "next_to_goal": next_spot,
        "spot_gain": gain,
        "archive_yards": play["original_yards"],
        "recap_yards": recap,
    }


def _credits(
    pbp: pl.DataFrame,
) -> tuple[dict[str, list[Row]], dict[str, list[Row]], list[Row]]:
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
    spots = []
    for index, play in enumerate(plays):
        if not play["pass_attempt"]:
            continue
        play["previous_play_id"] = plays[index - 1]["id"] if index else None
        following = plays[index + 1] if index + 1 < len(plays) else None
        play["following_play_id"] = following["id"] if following else None
        play["next_same_drive"] = bool(following and following["drive.id"] == play["drive.id"])
        play["original_yards"] = play["yds_receiving"]
        # The interception's direction was parsed into the passer name.
        if play["id"] == 3401260350049:
            play["passer_player_name"] = "D.Brees"
        if play["id"] in JEFFERY or play["id"] in RECAP_YARDS:
            spots.append(_check_spot(play, plays[index + 1]))
        attempts[play["passer_player_name"]].append(play)
        if play["completion"]:
            catches[play["receiver_player_name"]].append(play)

    jeffery = catches["Alshon Jeffery"]
    if len(jeffery) != 2 or sum(p["yds_receiving"] for p in jeffery) != 22:
        raise ContractError("Jeffery credits differ from the Chicago recap")
    return attempts, catches, spots


def unnamed_attempts(pbp: pl.DataFrame) -> pl.DataFrame:
    """Return candidate throws for gamebook review, without inferring a target."""
    attempts, _, _ = _credits(pbp)
    return pl.DataFrame([
        {
            "game_id": GAME, "play_id": play["id"], "order": play["game_play_number"],
            "drive_id": play["drive.id"], "drive_team_id": play["pos_team_id"],
            "drive_team": play["drive.team.abbreviation"], "yards_to_goal": play["start.yardsToEndzone"],
            "passer": passer, "passer_attempt": number, "interception": play["int"],
            "previous_play_id": play["previous_play_id"], "following_play_id": play["following_play_id"],
            "next_same_drive": play["next_same_drive"],
            # An interception may also have an intended receiver.
            "needs_target_review": True,
        }
        for passer, throws in attempts.items() for number, play in enumerate(throws, 1)
        if play["receiver_player_name"] is None
    ]).sort("order")


def replay(pbp: pl.DataFrame, summary: Row, passing: pl.DataFrame) -> pl.DataFrame:
    """Return the original passer comparison for callers that do not need spots."""
    return replay_with_spots(pbp, summary, passing)[0]


def replay_with_spots(
    pbp: pl.DataFrame, summary: Row, passing: pl.DataFrame
) -> tuple[pl.DataFrame, pl.DataFrame]:
    passers, spots, _ = replay_details(pbp, summary, passing)
    return passers, spots


def replay_details(
    pbp: pl.DataFrame, summary: Row, passing: pl.DataFrame
) -> tuple[pl.DataFrame, pl.DataFrame, pl.DataFrame]:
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
    attempts, catches, spots = _credits(pbp)
    # The 16 throws without a named receiver cannot be assigned from
    # this feed. Named incompletions use initial.surname on this roster.
    throws = [play for group in attempts.values() for play in group]
    named = Counter((p["pos_team_id"], p["receiver_player_name"]) for p in throws)
    target_review = []
    available = Counter(p["pos_team_id"] for p in throws)
    lines = passing.filter(pl.col("game_id") == GAME)
    if lines["athlete_id"].n_unique() != lines.height:
        raise ContractError("duplicate exhibition passing line")
    original = {r["athlete_id"]: r for r in lines.to_dicts()}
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
                    short = name[0] + "." + name.split()[-1]
                    if not isinstance(line.get("TGTS"), str) or not line["TGTS"].isdecimal():
                        raise ContractError(f"missing or invalid exhibition targets for {name}")
                    targets = int(line["TGTS"])
                    identified = named[drive, name] + named[drive, short]
                    if targets < identified:
                        raise ContractError(f"exhibition targets below named throws for {name}")
                    target_review.append({
                        "athlete_id": int(player["athlete"]["id"]), "name": name,
                        "box_team_id": box, "drive_team_id": drive, "named_throws": identified,
                        "catches": len(rows), "named_incompletions": identified - len(rows),
                        "targets": targets, "targets_without_named_play": targets - identified,
                    })
                    available[drive] -= targets
                    if available[drive] < 0:
                        raise ContractError(f"exhibition targets exceed team attempts for {drive}")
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
                yards = sum(p["yds_receiving"] for p in rows)
                if yards != int(line["YDS"]) or sum(
                    p["pass_td"] for p in rows
                ) != int(line["TD"]):
                    raise ContractError("exhibition yards or touchdowns disagree")
                # AVG is per attempt for passers and per catch for receivers.
                # The box rounds 69 yards on four catches up to 17.3.
                average = Decimal(yards) / len(rows) if rows else Decimal(0)
                if line.get("AVG") != str(average.quantize(Decimal("0.1"), rounding=ROUND_HALF_UP)):
                    raise ContractError("exhibition average disagrees with play credits")
    if original or attempts or catches or len(result) != 6:
        raise ContractError("incomplete exhibition roster")
    # Even when both named-play floors and team ceilings hold, a transfer
    # between receivers can invent attribution for an unidentified throw.
    review = pl.DataFrame(target_review)
    if read_digest(review.select("athlete_id", "targets").to_dicts()) != TARGETS:
        raise ContractError("exhibition targets differ from captured box")
    # The drive team is authoritative here, not the reversed box heading.
    # A target gap narrows the team-level review, never the individual throw.
    unknown = Counter(p["pos_team_id"] for p in throws if p["receiver_player_name"] is None)
    for team_id in available:
        gaps = sum(r["targets_without_named_play"] for r in target_review if r["drive_team_id"] == team_id)
        if unknown[team_id] != gaps + available[team_id]:
            raise ContractError("unreconciled exhibition target coverage")
    review = review.with_columns(
        pl.col("drive_team_id").replace_strict(dict(unknown)).alias("team_unnamed_attempts"),
        pl.col("drive_team_id").replace_strict(dict(available)).alias("team_attempts_without_box_target"),
    )
    return pl.DataFrame(result).sort("athlete_id"), pl.DataFrame(spots), review
