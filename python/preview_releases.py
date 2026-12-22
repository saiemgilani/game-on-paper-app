"""Temporary access to five public releases while the SDV catalog catches up.

Only the authenticated processor can call this. The app must see "unknown
table" first. Never use for private feeds or as a general API outage fallback.
"""

from collections import OrderedDict
from datetime import date
from io import BytesIO
import logging
from time import monotonic
from urllib.parse import urlsplit

import polars as pl
import requests

# Tag, asset prefix, first supported season and filter column.
PANELS = {
    "cfb-war": ("cfb_player_war", "cfb_player_war", 2004, "player_id"),
    "nfl-breakdowns": ("nfl_adjusted_breakdowns", "adjusted_breakdowns", 1999, "team_id"),
    "nfl-phases": ("nfl_special_teams_phase", "special_teams_phase", 1999, "team_id"),
    "mbb-ledger": ("mbb_team_adjustment_ledger", "mbb_team_adjustment_ledger", 2005, "team_id"),
    "wbb-ledger": ("wbb_team_adjustment_ledger", "wbb_team_adjustment_ledger", 2017, "team_id"),
}
_MAX_FILE = 2 * 1024 * 1024
_MAX_ROWS = 16_000
# Per processor worker. Reuse the same season across all players and teams.
# The processor route holds its existing heavy-request semaphore for this entire read.
_cache: dict[str, OrderedDict[int, tuple[float, pl.DataFrame | None, bool]]] = {
    panel: OrderedDict() for panel in PANELS
}


def _download(url: str) -> BytesIO:
    deadline = monotonic() + 4
    with requests.get(url, allow_redirects=False, stream=True, timeout=(1, 2)) as start:
        if start.status_code == 404:
            raise FileNotFoundError("no season release")
        location = start.headers.get("Location", "")
        target = urlsplit(location)
        if start.status_code != 302 or (target.scheme, target.netloc) != ("https", "release-assets.githubusercontent.com"):
            raise ValueError("unexpected asset response")

    buf = BytesIO()
    with requests.get(location, allow_redirects=False, stream=True, timeout=(1, 2)) as response:
        if response.status_code != 200 or int(response.headers.get("Content-Length", 0)) > _MAX_FILE:
            raise ValueError("unavailable or oversized asset")
        for chunk in response.iter_content(65536):
            if monotonic() > deadline or buf.tell() + len(chunk) > _MAX_FILE:
                raise ValueError("asset budget exceeded")
            buf.write(chunk)
    buf.seek(0)
    return buf


def _season(panel: str, season: int) -> pl.DataFrame | None:
    tag, prefix, _, key = PANELS[panel]
    cache = _cache[panel]
    if season in cache and cache[season][0] > monotonic():
        cache.move_to_end(season)
        if cache[season][2]:
            raise ValueError("previous release read failed")
        return cache[season][1]

    url = f"https://github.com/sportsdataverse/sportsdataverse-data/releases/download/{tag}/{prefix}_{season}.parquet"
    failed = False
    try:
        df = pl.read_parquet(_download(url), n_rows=_MAX_ROWS + 1, parallel="none")
        if (not 0 < df.height <= _MAX_ROWS or df.estimated_size() > 5 * 1024 * 1024
                or df["season"].null_count() or not (df["season"] == season).all()
                or df[key].null_count()):
            raise ValueError("unexpected panel data")
    except FileNotFoundError:
        df = None
    except Exception as exc:
        failed = True
        # An exception message could include GitHub's signed redirect.
        logging.warning("Unavailable preview release %s %s (%s)", panel, season, type(exc).__name__)
        df = None
    cache[season] = (monotonic() + (900 if df is not None else 60), df, failed)
    cache.move_to_end(season)
    if len(cache) > 2:
        cache.popitem(last=False)
    if failed:
        raise ValueError("release read failed")
    return df


def panel_rows(panel: str, season: int, identity: int) -> list[dict] | None:
    config = PANELS.get(panel)
    if config is None or not 0 < identity <= 2**31 - 1:
        return None
    _, _, first, key = config
    if not first <= season <= date.today().year + int(panel.endswith("-ledger")):
        return None
    df = _season(panel, season)
    if df is None:
        return None
    rows = df.filter(pl.col(key).cast(pl.String) == str(identity))
    if panel.endswith("-ledger"):
        if (not 0 < rows.height < 60 or rows["game_id"].n_unique() != rows.height
                or rows["game_id"].null_count() or set(rows["games"].to_list()) != {rows.height}):
            return None
    elif panel == "cfb-war" and rows.is_empty():
        return []
    elif rows.height != 1:
        return None
    return rows.to_dicts()


class Busy(Exception):
    """No spare processor slot for an optional read."""


def read_panel(panel: str, season: int, identity: int, *, capacity):
    # Reserve the health thread. A busy processor must drop optional reads immediately.
    if not capacity.acquire(blocking=False):
        raise Busy
    try:
        return panel_rows(panel, season, identity)
    finally:
        capacity.release()
