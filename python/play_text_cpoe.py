"""An estimate of each NFL passer's CPOE while the box has none, from sportsdataverse-py's ``nfl_play_text_cpoe``.

ESPN gives air yards on completions only, so the processor's own ``CPOE`` is null for a game read from ESPN. The
estimate goes beside it under its own names, never into ``CPOE``, so nothing downstream can take one for the other.
The Astro page prints it only where the 'nfl-live-cpoe' flag is on.
"""

from __future__ import annotations

import logging
from typing import Any

import polars as pl

import span_box

try:
    from sportsdataverse.nfl import nfl_play_text_cpoe
except ImportError:  # depends on the deployed sdv-py pin
    nfl_play_text_cpoe = None


def add_estimates(rows: list[dict[str, Any]] | None, plays: pl.DataFrame) -> None:
    """Give each passing row without a CPOE its ``CPOE_est`` and ``CPOE_est_att``, the attempts the estimate scores."""
    missing = [row for row in rows or [] if row.get("CPOE") is None]
    if not missing or nfl_play_text_cpoe is None:
        return
    estimates = {
        (row["pos_team"], row["passer_player_name"]): row
        for row in nfl_play_text_cpoe(plays).filter(pl.col("CPOE").is_not_null()).to_dicts()
    }
    for row in missing:
        estimate = estimates.get((row.get("pos_team"), row.get("passer_player_name")))
        if estimate:
            row["CPOE_est"] = round(estimate["CPOE"], 4)
            row["CPOE_est_att"] = estimate["CPOE_att"]


def add_to_game(payload: dict[str, Any], frame: pl.DataFrame) -> None:
    """The full game's passing rows and each quarter's and half's."""
    add_estimates((payload.get("advBoxScore") or {}).get("pass"), frame)
    for key, box in (payload.get("advBoxScoreSpans") or {}).items():
        parsed = span_box.parse_span(key)
        if parsed is None or not isinstance(box, dict):
            continue
        try:  # one bad window must not cost the others
            add_estimates(box.get("pass"), frame.filter(parsed[1]))
        except Exception as exc:
            logging.getLogger("root").warning(f"play-text CPOE window {key} failed: {exc}")
