"""The /<league>/<id>/process payload: sdv-py's game-page frames as JSON for the Astro NbaGame adapter."""

from __future__ import annotations

import importlib
import logging
import math
from typing import Any

import polars as pl
from sportsdataverse.nba.nba_game_page import game_excitement

import game_story

PLAY_COLUMNS = [
    "id", "sequence_number", "game_play_number", "period_number", "clock_display_value",
    "start_game_seconds_remaining", "home_score", "away_score", "team_id", "text", "type_text",
    "scoring_play", "score_value", "shooting_play", "athlete_id_1", "athlete_id_2",
    "home_win_prob", "wp_delta", "wp_regime", "x_legacy", "y_legacy",
]


def _rows(df: pl.DataFrame, columns: list[str] | None = None) -> list[dict[str, Any]]:
    cols = [c for c in (columns or df.columns) if c in df.columns]
    out = df.select(cols).to_dicts()
    for row in out:  # polars gives None for null; NaN can survive a float column, and JSON has no NaN
        for k, v in row.items():
            if isinstance(v, float) and math.isnan(v):
                row[k] = None
    return out


def _int_or_none(v: Any) -> int | None:
    """ESPN linescore displayValue: '25', '25.0', or '-' for a period not played."""
    try:
        return int(float(v))
    except (TypeError, ValueError, OverflowError):
        return None


def _story(frames: dict, completed: bool) -> dict | None:
    """The game story, or None: a failure here must never cost the page."""
    try:
        return game_story.basketball(frames, completed)
    except Exception:  # noqa: BLE001 - fail-open, like every derived block of the payload
        logging.getLogger("root").exception(f"game story: {frames.get('league')} story failed; the panel is left out")
        return None


LIVE_STINT_COLUMNS = ["athlete_id", "period", "clock_in", "clock_out", "seconds", "pts", "opp_pts", "plus_minus", "on_floor"]


def _live_stints(frames: dict, completed: bool, team_ids: dict[str, int]) -> dict[str, list[dict]] | None:
    """A live college game's stints a side, from ESPN's substitutions (sdv-py {mbb,wbb}_live_stints).

    None for a final (the Data API has its stints), for the NBA and WNBA, with an sdv-py from before the function, and
    when it fails: like the story, it must never cost the page.
    """
    league = frames["league"]
    if completed or league not in ("mbb", "wbb"):
        return None
    try:
        stints = getattr(importlib.import_module(f"sportsdataverse.{league}"), f"{league}_live_stints", None)
        if stints is None:
            return None
        rows = stints(frames["pbp"], frames["player_box"])
        return {ha: _rows(rows.filter(pl.col("team_id") == tid), LIVE_STINT_COLUMNS) for ha, tid in team_ids.items()}
    except Exception:  # noqa: BLE001 - fail-open, like every derived block of the payload
        logging.getLogger("root").exception(f"live stints: {league} failed; the panel is left out")
        return None


def _side(final: dict, home_away: str) -> dict:
    comps = final["header"]["competitions"][0]["competitors"]
    return next(c for c in comps if c.get("homeAway") == home_away)


def build_payload(game_id: int, final: dict, frames: dict, regulation_periods: int | None = None) -> dict[str, Any]:
    """Shape sdv-py's frames into the NbaProcessorPayload the Astro adapter reads."""
    comp = final["header"]["competitions"][0]
    status = comp.get("status", {})
    home, away = _side(final, "home"), _side(final, "away")
    team_box: pl.DataFrame = frames["team_box"]
    rates: pl.DataFrame = frames["team_game_rates"]
    player_box: pl.DataFrame = frames["player_box"]
    prates: pl.DataFrame = frames["player_game_rates"]
    if prates.height:
        players = player_box.join(prates.select("athlete_id", "ts_pct", "usg_pct"), on="athlete_id", how="left")
    else:
        players = player_box.with_columns(
            pl.lit(None, dtype=pl.Float64).alias("ts_pct"), pl.lit(None, dtype=pl.Float64).alias("usg_pct")
        )

    # who is on the floor and every stint so far: a live college game only, and no key otherwise, so every other payload is
    # what it was. The page reads it under the 'bball-live-lineups' preview flag (astro/src/basketball/liveLineups.ts).
    completed = bool(status.get("type", {}).get("completed", False))
    stints = _live_stints(frames, completed, {"home": int(home["id"]), "away": int(away["id"])})

    def team(side: dict) -> dict[str, Any]:
        tid = int(side["id"])
        box = _rows(team_box.filter(pl.col("team_id") == tid))
        rr = _rows(rates.filter(pl.col("team_id") == tid)) if rates.height else []
        return {
            "team_id": tid,
            "box": box[0] if box else None,
            "rates": rr[0] if rr else None,
            "linescores": [_int_or_none(ls.get("displayValue")) for ls in side.get("linescores", [])],
        }

    return {
        "gameId": game_id,
        "source": "processor",
        "header": final["header"],
        "venue": ((final.get("gameInfo") or {}).get("venue") or {}).get("fullName"),
        "teamInfo": {"home": home["team"], "away": away["team"]},
        "status": {
            "name": status.get("type", {}).get("name"),
            "completed": completed,
            "period": status.get("period"),
            "display_clock": status.get("displayClock"),
            "detail": status.get("type", {}).get("detail"),
        },
        "prior": frames["prior"],
        "periods": frames["periods"],
        "regulation_periods": regulation_periods,
        "teams": {"home": team(home), "away": team(away)},
        "players": {
            "home": _rows(players.filter(pl.col("team_id") == int(home["id"]))),
            "away": _rows(players.filter(pl.col("team_id") == int(away["id"]))),
        },
        "plays": _rows(frames["pbp"], PLAY_COLUMNS),
        # sdv-py BB-D28 on the same WP series as `plays`: {gei, lead_changes, max_swing_pts, completed}.
        # Additive; the page reads it only under the 'bball-gei' flag (NbaWinProbability.astro).
        "excitement": game_excitement(
            frames["pbp"], league=frames["league"], regulation_periods=frames["regulation_periods"]
        ),
        # sdv-py BB-D31, counted from the plays (live too): each side's team split row (null before the tip) and its
        # players' split rows. Additive; the page reads the team rows only under 'bball-team-grid' (BB-G32).
        # sdv-py's game story (how the winner won it), finals only and fail-open; the page reads it only under
        # the 'game-story' preview flag (components/GameStory.astro).
        "gameStory": _story(frames, completed),
        **({"liveStints": stints} if stints is not None else {}),
        "splits": {
            ha: {
                "team": next(iter(_rows(frames["team_game_splits"].filter(pl.col("team_id") == int(side["id"])))), None),
                "players": _rows(frames["player_game_splits"].filter(pl.col("team_id") == int(side["id"]))),
            }
            for ha, side in (("home", home), ("away", away))
        },
        # sdv-py BB-D40 on the same plays: each side's team_game_expected row (null before the tip); its expected
        # columns are null when the league's shot cells could not be read. Read only under 'bball-situational-box'.
        "expected": {
            ha: next(iter(_rows(frames["team_game_expected"].filter(pl.col("team_id") == int(side["id"])))), None)
            for ha, side in (("home", home), ("away", away))
        },
    }
