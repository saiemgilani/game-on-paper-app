"""Guard both repaired shootouts, including the possession before the first attempt."""

import hashlib

import polars as pl

from tools.football_extremes import FIELDS, validate
from tools.nfl_usage import Row

# Both the served feed and replay have these exact sets of IDs. A replacement
# row can hide a deleted play even when counts and all six attempts still match.
ID_DIGESTS = {
    401858528: "6fc35bd862e506dd1a4cd15a5e60a70ae80823edb9e87c869071a7ab1a0a3a6a",
    401866418: "31c0968ac3ab772f4acbecab5b6f558630b7ed4fa024cd9ef32544d265fb9181",
}

# (home, away, play count, final sequence). From the 2026 ESPN summaries.
# Sequence rows are (id, period, offense, home score, away score, type, expected WPA sign).
# The penalty in 4OT must preserve WP. The final attempt belongs to the losing visitor.
CONTROLS = {
    401858528: (130, 26, 179, [
        (401858528807, 6, 26, 16, 16, "Field Goal Good", None),
        (401858528819, 7, 26, 16, 16, "Two Point Pass", -1),
        (401858528828, 7, 130, 18, 16, "Two Point Pass", 1),
    ]),
    401866418: (195, 55, 186, [
        (401866418846, 6, 55, 27, 27, "Field Goal Good", None),
        (401866418859, 7, 55, 27, 27, "Two Point Pass", -1),
        (401866418865, 7, 195, 27, 27, "Two Point Pass", -1),
        (401866418877, 8, 195, 29, 27, "Two Point Rush", 1),
        (401866418884, 8, 55, 29, 27, "Penalty", 0),
        (401866418888, 8, 55, 29, 27, "Two Point Pass", -1),
    ]),
}
COLUMNS = [*FIELDS, "season", "game_play_number", "homeScore", "awayScore"]


def check_sequence(game: int, plays: pl.DataFrame) -> None:
    """Require the same game and score progression without hardcoding model probabilities."""
    home, away, _, sequence = CONTROLS[game]
    validate(plays)
    for key, expected in (("season", 2026), ("game_id", game), ("homeTeamId", home), ("awayTeamId", away)):
        if plays[key].null_count() or not (plays[key] == expected).all():
            raise ValueError(f"unexpected {key}")
    order = plays["game_play_number"]
    if not order.dtype.is_integer() or order.null_count() or order.n_unique() != plays.height or (order <= 0).any():
        raise ValueError("invalid play order")
    final = plays.sort("game_play_number").tail(len(sequence))
    previous = None
    identity = ("id", "period", "start.pos_team.id", "homeScore", "awayScore", "type.text")
    for row, control in zip(final.iter_rows(named=True), sequence, strict=True):
        if tuple(row[k] for k in identity) != control[:-1]:
            raise ValueError(f"unexpected play or score at {control[0]}")
        if previous is not None and abs(previous - row["home_wp_before"]) > 1e-6:
            raise ValueError(f"broken probability chain at {control[0]}")
        previous = row["home_wp_after"]
        sign = (row["wpa"] > 0) - (row["wpa"] < 0)
        if control[-1] is not None and sign != control[-1]:
            raise ValueError(f"wrong WPA direction at {control[0]}")
    if previous != 1:
        raise ValueError("winning team missing terminal probability")


def shootout(game: int, plays: pl.DataFrame) -> Row:
    report: Row = {"game": game, "plays": plays.height, "passed": False}
    if plays.height != CONTROLS[game][2]:
        return {**report, "failure": "unexpected game inventory"}
    identities = ",".join(map(str, plays["id"].sort()))
    if hashlib.sha256(identities.encode()).hexdigest() != ID_DIGESTS[game]:
        return {**report, "failure": "play IDs changed"}
    try:
        check_sequence(game, plays)
    except ValueError as exc:
        return {**report, "failure": str(exc)}
    return {**report, "passed": True}
