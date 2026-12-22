"""Fetch the default participant-aware game or an already processed alternative source."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from sportsdataverse.cfb import CFBPlayProcess

from telemetry import stage


@dataclass(slots=True)
class FootballSource:
    processor: Any
    payload: dict | None
    served: str
    fallback: bool
    provenance: dict | None


def fetch_football(
    league: str,
    game_id: int,
    source: str | None,
    timings: dict,
    *,
    processor_spec: tuple[type, str],
    dispatch: Callable | None,
    roster_for: Callable | None,
) -> FootballSource:
    """Dispatch already returns a processed game. ESPN still needs the participant-aware pipeline."""
    cls, fetch_name = processor_spec
    if source is None or source == "espn":
        # The unchanged path. Deliberately NOT dispatch's espn adapter: that
        # one runs the processor with join_participants=False, which would
        # cost the default response its participant-derived columns.
        game = cls(gameId=game_id)
        game.join_participants = True
        # serving requests: skip the per-athlete lookups for names the participants
        # sidecar omits (sportsdataverse-py#1034 reads this; the processor's own roster
        # fetch is three requests from that release on)
        setattr(game, "resolve_missing", False)  # optional hook read via getattr by sdv-py
        with stage(timings, "espn_fetch"):
            getattr(game, fetch_name)()
        # the processor's own condition for fetching a roster (cfb_pbp __attach_player_ids)
        if (
            roster_for is not None
            and isinstance(game, CFBPlayProcess)
            and game.join_participants
            and game.game_roster is None
        ):
            with stage(timings, "roster_fetch"):
                game.game_roster = roster_for(game_id)

        return FootballSource(game, None, "espn", False, None)

    with stage(timings, "source_dispatch"):
        if dispatch is None:
            raise RuntimeError("football source dispatch unavailable")
        dispatched = dispatch(league, game_id, source=source)
    provenance = dispatched.provenance
    return FootballSource(dispatched.processor, dispatched.game, provenance["served"], provenance["fallback"], provenance)
