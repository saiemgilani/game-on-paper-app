"""Air yards on every charted throw of a finished NFL game.

ESPN gives no air yards: from 2025 the processor works them out for completions, and before that for nothing. The
published play-by-play (release ``espn_nfl_pbp``, one file a season) carries the NFL's own number for every charted
throw from 2006 on, on ESPN's play ids, and says so in ``air_yards_source`` (nfl-data
``nfl_espn_build/native_air_yards.py``). This puts those numbers on a final's plays and rebuilds its box score, before
the quarter and half boxes are cut from the same plays. A live game keeps ESPN's completions.

The payload's ``airYardsSource`` says how it went: ``nfl`` (filled), ``espn`` (the file has nothing to fill this game
with, and will not) or ``waiting`` (the read failed, or the game is under a week old and not in the file yet: ask again).
The site keeps no ``waiting`` payload for good (astro/src/resources/python.ts).

A season is a 17-19 MB download and ~20k small rows kept, held in memory per worker for CACHE_SECONDS.
"""

from __future__ import annotations

import io
import logging
import threading
import time
import urllib.request
from datetime import datetime
from typing import Any

import polars as pl

URL = (
    "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/"
    "espn_nfl_pbp/play_by_play_{season}.parquet"
)
FIRST_SEASON = 2006  # the NFL's charting starts here
PRESEASON = 1  # ESPN's season type; not charted
CACHE_SECONDS = 60 * 60
RETRY_SECONDS = 5 * 60
TIMEOUT_SECONDS = 5  # one stalled read
MIN_FOUND = 0.9  # share of a game's charted throws that must be among ESPN's plays, or the two are not the same game log
BUDGET_SECONDS = 20  # the whole download: gunicorn kills a worker at 120 s
# the file is rebuilt nightly and may trail the NFL's feed by days; a game not in it after this long never will be
WAIT_SECONDS = 7 * 24 * 60 * 60

VALUES = ("air_yards", "yards_after_catch", "air_yardsToEndzone")
NFL, ESPN, WAITING = "nfl", "espn", "waiting"

_SCHEMA = {"game_id": pl.Int64, "id": pl.Int64, **dict.fromkeys(VALUES, pl.Int64)}
_cache: dict[int, tuple[float, pl.DataFrame | None]] = {}
_lock = threading.Lock()
log = logging.getLogger("root")


def _get(url: str) -> bytes:
    deadline = time.monotonic() + BUDGET_SECONDS
    out = io.BytesIO()
    with urllib.request.urlopen(url, timeout=TIMEOUT_SECONDS) as r:  # noqa: S310 - fixed https url
        while chunk := r.read1(1 << 20):  # what has arrived, so a slow download meets the deadline too
            out.write(chunk)
            if time.monotonic() > deadline:
                raise TimeoutError(f"{out.tell()} bytes in {BUDGET_SECONDS}s")
    return out.getvalue()


def charted_throws(body: bytes) -> pl.DataFrame:
    """The season file's throws with the NFL's number. A file built before it carried them raises: that is not a season
    without any."""
    plays = pl.read_parquet(io.BytesIO(body), columns=[*_SCHEMA, "air_yards_source"])
    # strict: an id that is not a whole number raises rather than joining to nothing
    return plays.filter(pl.col("air_yards_source") == NFL).select(
        pl.col(c).cast(t) for c, t in _SCHEMA.items()
    )


def season_throws(season: int, now: float | None = None) -> pl.DataFrame | None:
    """The season's charted throws, or None when the read failed. A 404 is a failed read too: an upload that replaces the
    file takes the old one down first."""
    with _lock:  # one download at a time: a second request for the season finds it held
        now = time.time() if now is None else now
        held = _cache.get(season)
        if held and now - held[0] < (CACHE_SECONDS if held[1] is not None else RETRY_SECONDS):
            return held[1]
        throws = None
        try:
            throws = charted_throws(_get(URL.format(season=season)))
        except Exception as e:  # noqa: BLE001 - any failure leaves the game on ESPN's completions
            log.warning("nfl air yards %s unavailable: %r", season, e)
        _cache[season] = (now, throws)
        return throws


def _recent(date: str | None, now: float) -> bool:
    try:
        kickoff = datetime.fromisoformat(date or "").timestamp()
    except ValueError:
        return False
    return now - kickoff < WAIT_SECONDS


def apply(processor: Any, payload: dict[str, Any], game_id: int, now: float | None = None) -> str | None:
    """Fill a finished game's plays and box score in place. Returns the payload's ``airYardsSource``, None when it has none
    (not final, the preseason, before 2006, no plays)."""
    header = payload.get("header") or {}
    season = header.get("season") or {}
    comp = (header.get("competitions") or [{}])[0]
    year, frame = season.get("year"), getattr(processor, "plays_frame", None)
    if (
        ((comp.get("status") or {}).get("type") or {}).get("completed") is not True
        or not year
        or int(year) < FIRST_SEASON
        or season.get("type") == PRESEASON
        or frame is None
        or not frame.height
    ):
        return None
    now = time.time() if now is None else now
    throws = season_throws(int(year), now)
    if throws is None:
        return WAITING
    mine = throws.filter(pl.col("game_id") == int(game_id)).drop("game_id")
    if mine.is_empty():
        return WAITING if _recent(comp.get("date"), now) else ESPN

    # every new value is made before any is put in place, so a failure leaves the payload as it was. It would fail again on
    # the next request, so the game is not left waiting
    try:
        filled = _fill(frame, mine)
        box = processor.create_box_score(filled)
    except Exception as e:  # noqa: BLE001 - the page keeps ESPN's completions
        log.warning("nfl air yards not put on %s: %r", game_id, e)
        return ESPN
    values = {r.pop("id"): r for r in filled.select("id", *VALUES).to_dicts()}
    processor.plays_frame = filled
    payload["advBoxScore"] = box
    for play in payload["plays"]:
        play.update(values.get(play.get("id"), {}))
    return NFL


def _fill(frame: pl.DataFrame, throws: pl.DataFrame) -> pl.DataFrame:
    """The frame with the charted throws' VALUES, its columns and types unchanged. A throw the NFL did not chart has no
    air yards, as in the published file: ESPN's number, worked out from the catch, does not belong in the same average."""
    if frame.schema["id"] != pl.Int64:
        raise TypeError(f"play ids are {frame.schema['id']}")
    new = throws.rename({c: f"_{c}" for c in VALUES}).with_columns(_hit=pl.lit(True))
    out = frame.join(new, on="id", how="left", maintain_order="left", validate="m:1")
    found = throws["id"].is_in(frame["id"].to_list()).sum()
    if found < MIN_FOUND * throws.height:
        raise ValueError(f"{found} of {throws.height} charted throws are among ESPN's plays")
    hit = pl.col("_hit").fill_null(False)
    return out.with_columns(
        pl.when(hit)
        .then(pl.col(f"_{c}").cast(frame.schema[c]))
        .otherwise(pl.col(c) if c == "yards_after_catch" else pl.lit(None, frame.schema[c]))
        .alias(c)
        for c in VALUES
    ).select(frame.columns)
