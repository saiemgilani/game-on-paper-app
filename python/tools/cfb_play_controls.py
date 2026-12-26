"""Use the same replay controls on the candidate, the refit release and the served plays."""

import hashlib

import polars as pl

from tools.cfb_shootouts import CONTROLS, shootout
from tools.football_extremes import validate
from tools.nfl_usage import Row

STANFORD = 401858308
GAMES = (*CONTROLS, STANFORD)
# The Dec 23 replay keeps Stanford at 23 on play 401858308407. An earlier
# repair still lost a point for ten plays before recovering it on 401858308448.
SCORE_PATH = ["game_id", "season", "game_play_number", "id", "period", "homeTeamId", "awayTeamId",
              "start.pos_team.id", "homeScore", "awayScore"]
STANFORD_SHA256 = "7dcab6ecb58c4f5baec59719342e261f566d063d1e97c2e24fd28f3906bd6094"


def _score_digest(ordered: pl.DataFrame) -> str:
    rows = ordered.select(SCORE_PATH).write_csv(include_header=False, line_terminator="\n")
    return hashlib.sha256(rows.encode()).hexdigest()


def _stanford_deficit(ordered: pl.DataFrame) -> Row | None:
    """Identify the two captured one-point deficits only on an exact full-path match."""
    # The early replay lost a point on plays 91–100. The serving cut on
    # Dec 26 still had the loss through play number 184, including the
    # final. The 181 captured rows have non-contiguous play numbers.
    # Probe a copy for diagnosis only. The original control stays failed.
    for end in (100, 184):
        affected = pl.col("game_play_number").is_between(91, end)
        comparison = ordered.with_columns((pl.col("awayScore") + affected.cast(pl.Int64)).alias("awayScore"))
        if _score_digest(comparison) == STANFORD_SHA256:
            ids = ordered.filter(affected)["id"]
            return {"first_play": ids[0], "last_play": ids[-1], "plays": len(ids)}
    return None


def play_control(game: int, plays: pl.DataFrame) -> Row:
    if game in CONTROLS:
        report = shootout(game, plays)
        # Older processors passed every overtime check but charged the first
        # quarter's completed pass as a penalty. Michigan's offside was declined.
        if report["passed"] and game == 401858528:
            credit = plays.filter(pl.col("id") == 40185852876).select("start.pos_team.id", "type.text")
            if credit.rows() != [(26, "Pass Reception")]:
                return {**report, "passed": False, "failure": "declined offside erased UCLA reception at 40185852876"}
        return report
    if game != STANFORD:
        raise ValueError("unknown play control")
    report: Row = {"game": game, "plays": plays.height, "passed": False}
    try:
        validate(plays)
    except ValueError as exc:
        return {**report, "failure": str(exc)}
    if any(not plays[name].dtype.is_integer() for name in SCORE_PATH):
        return {**report, "failure": "expected integer play identities, order and scores"}
    ordered = plays.sort("game_play_number")
    if _score_digest(ordered) != STANFORD_SHA256:
        # The full digest still decides the result. Localize the ten known stale
        # credits by immutable ID, even if a producer has reordered the plays.
        window = (401858308407, 401858308410, 401858308415, 401858308419, 401858308423,
                  401858308427, 401858308433, 401858308436, 401858308440, 401858308445)
        observed = ordered.filter(pl.col("id").is_in(window)).select("id", "awayScore", "homeScore").rows()
        scores = {pid: [away, home] for pid, away, home in observed}
        return {**report, "failure": "Stanford play inventory, teams or scoring sequence changed",
                "away_point_deficit": _stanford_deficit(ordered),
                "expected_away_home": [23, 14],
                "score_differences": [{"play": pid, "away_home": scores.get(pid)}
                                      for pid in window if scores.get(pid) != [23, 14]]}
    if ordered["home_wp_after"][-1] != 0:
        return {**report, "failure": "missing terminal win probability for Stanford"}
    return {**report, "passed": True}
