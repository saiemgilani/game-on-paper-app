from functools import wraps
import math
import re
from typing import Any, TypeGuard

from flask import Flask, request, jsonify, Response, g
from datetime import datetime as dt, timezone as tz
from sportsdataverse.cfb import CFBPlayProcess
try:  # private to sportsdataverse-py, which the image tracks at main: a rename must not stop the app
    from sportsdataverse.cfb.cfb_game_rosters import _game_roster_entries
except ImportError:  # the processor then fetches the roster itself, unbounded, as before app._bounded_roster
    _game_roster_entries = None
from sportsdataverse.errors import AssetFetchError, NoDataError
import requests
import time
from sportsdataverse.nfl import NFLPlayProcess
from flask_compress import Compress
import orjson

import os
import logging
import threading
try:
    import fcntl
except ImportError:  # Windows: no cross-worker lock, so no cap (tests/test_old_game_slots.py skips)
    fcntl = None
import base64
import hmac
import urllib.parse
import urllib.request

from telemetry import TEL, stage, init_flask
from sentry_scrub import init_sentry
import gop_routes
import espn_proxy
import dq
import game_story
import paper_index
import qa
import share_card
from sportsdataverse.cfb import cfb_drive_summary as drive_summary
from sportsdataverse.cfb import cfb_situational_stats as situational_stats
import span_box
import playoff_projection

# Source switch (football-sources Stage 4). The allowed values ARE the
# contract's registry -- nothing here enumerates sources, so `shield` (and the
# rest) start working the moment this deploy's sportsdataverse-py pin carries
# their adapter. A pin older than sportsdataverse-py #525 has no contract at
# all; then only ESPN is offered and every other `source` is a 400.
try:
    from sportsdataverse.football.sources.dispatch import SOURCE_ORDER as _SOURCE_ORDER
    from sportsdataverse.football.sources.dispatch import AllSourcesFailed as _ALL_SOURCES_FAILED
    from sportsdataverse.football.sources.dispatch import _process_game as _dispatch_game
except ImportError:  # pragma: no cover - depends on the deployed sdv-py pin
    _SOURCE_ORDER, _dispatch_game, _ALL_SOURCES_FAILED = {}, None, None

# The basketball half (sportsdataverse-py #1063), same rules: the registry is the
# contract's, so the cdn.nba.com adapter (BB-D13) becomes selectable the moment
# the pin lists it in SOURCE_ORDER. It raises football's AllSourcesFailed.
try:
    from sportsdataverse.basketball.sources.dispatch import SOURCE_ORDER as _BB_SOURCE_ORDER
    from sportsdataverse.basketball.sources.dispatch import _process_game as _bb_dispatch_game
except ModuleNotFoundError as e:
    # an older pin has no basketball contract: ESPN only. A contract that exists but fails its own
    # imports must not quietly shrink /sources to ESPN, so that surfaces as a startup error.
    if e.name not in ("sportsdataverse.basketball", "sportsdataverse.basketball.sources",
                      "sportsdataverse.basketball.sources.dispatch"):
        raise
    _BB_SOURCE_ORDER, _bb_dispatch_game = {}, None

# The id map (docker-compose: SDV_DATA_API_URL / SDV_DATA_API_KEY) is read only on the source-switch path. Never call
# the Data API without a key: each 401 counts toward its per-IP failed-auth throttle (shot_cells.py has the same rule),
# so with no key the id-map leg is off and the alternate sources fall through, as they did before the map was wired.
if not (os.environ.get("SDV_DATA_API_KEY") or "").strip():
    os.environ.pop("SDV_DATA_API_URL", None)


def _source_order(league: str) -> tuple:
    """`league`'s selectable sources in failover order; ESPN alone when the pin has no registry."""
    registry = _BB_SOURCE_ORDER if league in BASKETBALL_PROCESSORS else _SOURCE_ORDER
    return tuple(registry.get(league) or ("espn",))


def _unknown_source(league: str, source: str):
    return jsonify(
        {"status": "bad", "message": f"unknown source {source!r} for {league}; known: {list(_source_order(league))}"}
    ), 400


def _provenance(served: str, requested: str, fallback_used: bool) -> dict:
    """The `provenance` block a `?source=` response carries, football and basketball alike."""
    return {
        "source": served,
        "requested": requested,
        "fallback_used": fallback_used,
        "contract_version": _SDV_VERSION,
        "contract_sha": _SDV_SHA,
    }

# span key -> drive-summary period windows (drives book to their start quarter)
_SPAN_PERIODS = {
    "q1": {1}, "q2": {2}, "q3": {3}, "q4": {4},
    "h1": {1, 2}, "h2": {3, 4}, "ot": "ot",
}

HTTP_TOKEN = os.getenv("PYTHON_HTTP_TOKEN")
if not HTTP_TOKEN:  # a raise, not an assert: `python -O` would strip an assert and start the server anyway
    raise RuntimeError("PYTHON_HTTP_TOKEN not provided, can not start server")

# Sentry error monitoring, PII-scrubbed (sentry_scrub.py); a no-op until SENTRY_DSN is set. Before the app exists,
# so the Flask integration hooks it.
init_sentry()

app = Flask(__name__)
app.config["LOG_TYPE"] = os.environ.get("LOG_TYPE", "stream")
app.config["LOG_LEVEL"] = os.environ.get("LOG_LEVEL", "INFO")

app.config["COMPRESS_BR_LEVEL"] = 4
app.config["COMPRESS_LEVEL"] = 5
app.config["COMPRESS_MIN_SIZE"] = 1024
Compress(app)


def _orjson_default(obj):
    """orjson fallback for types its native handling can't serialize.

    OPT_SERIALIZE_NUMPY covers the common numpy types (int*, uint*,
    float32/64, ndarray of those) but trips on object-dtype arrays,
    numpy strings, or numpy scalars in less-common dtypes — which
    pop up when sportsdataverse stores mixed-content lists. Duck-
    typing via tolist()/item() handles these without importing numpy
    (which we dropped above when removing the np.array().tolist()
    wraps in the top-level result dict).
    """
    if hasattr(obj, "tolist"):
        return obj.tolist()
    if hasattr(obj, "item"):
        return obj.item()
    raise TypeError(f"orjson: unsupported type {type(obj).__name__}")


@app.after_request
def after_request(response):
    logger = logging.getLogger("app.access")
    logger.info(
        "[python] %s [%s] %s %s %s",
        request.remote_addr,
        dt.now(tz=tz.utc).strftime("%d/%b/%Y:%H:%M:%S.%f")[:-3],
        request.method,
        request.path,
        response.status,
    )
    return response


init_flask(app, TEL)
TEL.start()
app.register_blueprint(gop_routes.bp)
app.register_blueprint(espn_proxy.bp)


def require_auth_token(func):
    @wraps(func)
    def check_token(*args, **kwargs):
        try:
            headers = request.headers
            bearer = headers.get("Authorization")
            # explicit raises, not asserts: `python -O` strips an assert, and with it the check
            if not bearer:
                raise ValueError("Bearer Auth not provided in this request")

            raw_token = bearer.split()[1]
            token = base64.b64decode(raw_token).decode("ascii")
            # constant time, as gop_routes._authed does; an unset token matches nothing
            if not HTTP_TOKEN or not hmac.compare_digest(token, HTTP_TOKEN):
                raise ValueError("provided token value did not match expected token")

            # the Worker's forwarded X-GOP-Client-* headers are trusted only past this check
            g.gop_authed = True
            # Otherwise just send them where they wanted to go
            return func(*args, **kwargs)
        except Exception as e:
            if g.get("gop_authed"):
                # the route itself failed past the auth check: an error (a Sentry event, with its stack)
                logging.getLogger("root").exception(f"ERROR in route after auth: {e}")
            else:
                # a rejected caller is expected traffic, not an error
                logging.getLogger("root").warning(f"ERROR while checking token: {e}")
            return jsonify({"status": "bad", "message": "Access denied"}), 401

    return check_token


# One heavy /process per worker at a time. gunicorn runs `threads = 2` so a light request
# (/healthcheck, /gop/ingest) always finds a free thread, but nothing enforced that spare: on
# 2026-11-16 a crawl of ~4,800 cold games (one user agent, ~4,200 IPs) filled every thread,
# /healthcheck queued behind them and the uptime probe paged "down in all regions" three times.
# A second /process in the same worker answers 503 at once; the Worker retries it, usually onto
# an idle worker (resources/python.ts requestProcessor).
_HEAVY = threading.BoundedSemaphore(1)


def one_heavy_at_a_time(func):
    @wraps(func)
    def run(*args, **kwargs):
        if not _HEAVY.acquire(blocking=False):
            return _busy()
        try:
            return func(*args, **kwargs)
        finally:
            _HEAVY.release()

    return run


def _busy():
    game_id = (request.view_args or {}).get("game_id")
    if game_id is not None:  # the request log keys a busy answer on its game too (telemetry._gop_after)
        g.gop_meta = {**getattr(g, "gop_meta", {}), "game_id": str(game_id), "league": request.path.split("/")[1]}
    resp = jsonify({"status": "busy", "message": "Processor busy, retry shortly."})
    resp.headers["Retry-After"] = "5"
    return resp, 503


# A football game from before 2010 (an old-format ESPN id, 24x-29x for 2004-2009) may hold at most
# OLD_GAME_SLOTS of this host's workers at once; past that it answers busy like one_heavy_at_a_time,
# so a crawl of old games leaves the other workers to this season's. The 2026-11-16 crawl was ~4,800
# old games from ~4,200 IPs, one request each: no per-IP limit at the Worker sees it, and a
# crawler behind a desktop Chrome user agent is unlikely to honour robots.txt. A settled final is served from R2 before it
# gets here (astro resources/python.ts retrieveProcessedGame), so only a cold game takes a slot.
# One lock file per slot, flock'd: the kernel drops a lock when its worker dies, SIGKILL included.
# Two of production's 8 workers, and always one fewer than the host has (gunicorn.conf.py sets
# GOP_WORKERS), so a small host keeps a worker for this season's games.
OLD_GAME_SLOTS = max(1, min(2, int(os.getenv("GOP_WORKERS", "8")) - 1))
_OLD_ID_CEILING = 300_000_000
_SLOT_DIR = os.getenv("GOP_SLOT_DIR", "/tmp")


def old_games_capped(func):
    @wraps(func)
    def run(*args, game_id: int, **kwargs):
        if fcntl is None or game_id >= _OLD_ID_CEILING:
            return func(*args, game_id=game_id, **kwargs)
        for k in range(OLD_GAME_SLOTS):
            try:
                fd = os.open(os.path.join(_SLOT_DIR, f"gop-old-game-{k}.lock"), os.O_CREAT | os.O_RDWR, 0o600)
            except OSError as e:  # a missing or read-only GOP_SLOT_DIR: run uncapped, never fail the game
                logging.getLogger("root").warning(f"old-game slots off, {_SLOT_DIR} unusable: {e}")
                return func(*args, game_id=game_id, **kwargs)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:  # another worker holds this slot
                os.close(fd)
                continue
            except OSError as e:  # a lock that cannot be taken at all is a broken backend, not a full host
                os.close(fd)
                logging.getLogger("root").warning(f"old-game slots off, flock failed: {e}")
                return func(*args, game_id=game_id, **kwargs)
            try:
                return func(*args, game_id=game_id, **kwargs)
            finally:
                os.close(fd)  # closing the descriptor releases its lock
        return _busy()

    return run


# 'live-shared-copy' (astro src/utils/features.ts, F5): a per-box cap on the live games this host computes. The Worker
# sends X-GOP-Live only with the flag on, for a live game's read through its shared copy (astro resources/liveCopy.ts),
# so with the flag off nothing here runs. The F5 targets for an 8-core box are ~25 live football or ~150 live
# basketball/hockey/baseball games; a football game weighs 150 / 25 = 6 against the budget of 150, a policy choice
# rather than the cost ratio (a live football /process is ~9 s of CPU, any other league's ~0.4 s). At one compute a
# game a minute, 25 football games take ~3.75 cores, about half the box, the rest kept for crawls. A game keeps its
# place while it keeps asking (about once a minute through the shared copy), first come first served; one quiet for
# LIVE_WINDOW_S gives it up. A new game past the budget answers 503 `live-cap`, never retried: the Worker serves the
# game's last shared copy, or the page's 503 with Retry-After when there is none. The registry is per container
# (GOP_SLOT_DIR, /tmp): a new container starts it empty. GOP_LIVE_BUDGET is read at start.
LIVE_BUDGET = int(os.getenv("GOP_LIVE_BUDGET", "150"))
LIVE_WINDOW_S = 180
_LIVE_WEIGHT = {"cfb": 6, "nfl": 6}


def _live_dir() -> str:
    return os.path.join(_SLOT_DIR, "gop-live")


def _admit_live(league: str, game_id: int) -> bool:
    """Whether this host computes one more live game: one it already holds, or room in LIVE_BUDGET. One file per game,
    its mtime the last time it was admitted; flock'd across workers where there is a flock. A broken backend admits."""
    now = time.time()
    try:
        os.makedirs(_live_dir(), exist_ok=True)
        lock = os.open(os.path.join(_live_dir(), ".lock"), os.O_CREAT | os.O_RDWR, 0o600)
    except OSError as e:  # never fail a game on an unusable GOP_SLOT_DIR
        logging.getLogger("root").warning(f"live cap off, {_live_dir()} unusable: {e}")
        return True
    try:
        if fcntl is not None:
            fcntl.flock(lock, fcntl.LOCK_EX)
        mine = f"{league}-{game_id}"
        used, held = 0, False
        for name in os.listdir(_live_dir()):
            if name.startswith("."):
                continue
            path = os.path.join(_live_dir(), name)
            try:
                if now - os.path.getmtime(path) > LIVE_WINDOW_S:
                    os.remove(path)
                    continue
            except OSError:  # another worker removed it first
                continue
            if name == mine:
                held = True
            else:
                used += _LIVE_WEIGHT.get(name.split("-")[0], 1)
        if not held and used + _LIVE_WEIGHT.get(league, 1) > LIVE_BUDGET:
            return False
        path = os.path.join(_live_dir(), mine)
        with open(path, "a"):
            pass
        os.utime(path, (now, now))
        return True
    except OSError as e:
        logging.getLogger("root").warning(f"live cap off: {e}")
        return True
    finally:
        os.close(lock)  # closing the descriptor releases its lock


# Outside one_heavy_at_a_time: a refusal is never masked by a busy 503 (which the Worker retries), and a held game
# stays fresh while the box is busy. A game admitted and then answered busy keeps its place: it is being watched,
# and its retry is the compute.
def live_games_capped(func):
    @wraps(func)
    def run(*args, game_id: int, **kwargs):
        if request.headers.get("X-GOP-Live") != "1" or _admit_live(request.path.split("/")[1], game_id):
            return func(*args, game_id=game_id, **kwargs)
        resp, code = _busy()
        g.gop_meta = {**getattr(g, "gop_meta", {}), "render_outcome": "live-cap"}  # the request log tells it from a busy 503
        resp.set_data(orjson.dumps({"status": "live-cap", "message": "Too many live games on this server right now."}))
        resp.headers["Retry-After"] = "60"
        resp.headers["X-GOP-No-Retry"] = "1"  # the Worker serves the last shared copy; a retry would find the box as full
        return resp, code

    return run



# Flat columns sdv-py adds that the site rebuilds as nested objects below;
# dropped from every record after the fold so the payload carries each once.
_BAD_COLS = [
    "start.distance",
    "start.yardLine",
    "start.team.id",
    "start.down",
    "start.yardsToEndzone",
    "start.posTeamTimeouts",
    "start.defTeamTimeouts",
    "start.defPosTeamTimeouts",
    "start.shortDownDistanceText",
    "start.possessionText",
    "start.downDistanceText",
    "start.pos_team_timeouts",
    "start.def_pos_team_timeouts",
    "clock.displayValue",
    "type.id",
    "type.text",
    "type.abbreviation",
    "end.distance",
    "end.yardLine",
    "end.team.id",
    "end.down",
    "end.yardsToEndzone",
    "end.posTeamTimeouts",
    "end.defTeamTimeouts",
    "end.defPosTeamTimeouts",
    "end.shortDownDistanceText",
    "end.possessionText",
    "end.downDistanceText",
    "end.pos_team_timeouts",
    "end.def_pos_team_timeouts",
    "expectedPoints.before",
    "expectedPoints.after",
    "expectedPoints.added",
    "winProbability.before",
    "winProbability.after",
    "winProbability.added",
    "scoringType.displayName",
    "scoringType.name",
    "scoringType.abbreviation",
]


def _game_drives(processed_game):
    """ESPN's drives grouping in game order, each drive exactly once.

    A live ESPN summary lists the drive in ``drives.current`` inside
    ``drives.previous`` as well (DEN @ KC 401872931, 2026-09-14), so appending
    ``current`` to ``previous`` counted that drive twice: an extra drive for
    the team, a 23rd chart row where 22 drives were played, and every average
    (scoring %, yards, plays, time of possession) skewed. The frontend's drives
    table already dedupes by id; the drive summary never did. First occurrence
    wins, which keeps game order.
    """
    grouping = processed_game.get("drives") or {}
    drives = list(grouping.get("previous") or [])
    if grouping.get("current"):
        drives.append(grouping["current"])
    seen, unique = set(), []
    for drive in drives:
        key = drive.get("id") if isinstance(drive, dict) else None
        if key is not None:
            if key in seen:
                continue
            seen.add(key)
        unique.append(drive)
    return unique


def _frameless_features(game):
    """The frame-dependent features a request loses when ``plays_frame`` is absent.

    Span boxes are listed only when span_box's own lookup also comes up empty:
    it falls back to ``plays_json`` when that is still a polars frame, so the
    log must not report a feature skipped that in fact rendered.
    """
    if getattr(game, "plays_frame", None) is not None:
        return []
    skipped = ["drive summary", "situational stats"]
    if span_box._plays_frame(game) is None:
        skipped.append("span boxes")
    skipped.append("paper index")
    return skipped


def _reshape_records(plays):
    """Fold sdv-py's flat dotted columns back into ESPN's nested shape.

    League-agnostic: CFBPlayProcess and NFLPlayProcess emit the same dotted
    columns for everything read here. Mutates ``plays`` in place; non-finite
    floats become None so orjson emits null rather than raising.
    """
    for record in plays:
        record["clock"] = {
            "displayValue": record["clock.displayValue"],
            "minutes": record["clock.minutes"],
            "seconds": record["clock.seconds"],
        }

        record["type"] = {
            "id": record["type.id"],
            "text": record["type.text"],
            "abbreviation": record["type.abbreviation"],
        }
        record["modelInputs"] = {
            "start": {
                "down": record["start.down"],
                "distance": record["start.distance"],
                "yardsToEndzone": record["start.yardsToEndzone"],
                "TimeSecsRem": record["start.TimeSecsRem"],
                "adj_TimeSecsRem": record["start.adj_TimeSecsRem"],
                "pos_score_diff": record["pos_score_diff_start"],
                "posTeamTimeouts": record["start.posTeamTimeouts"],
                "defTeamTimeouts": record["start.defPosTeamTimeouts"],
                "ExpScoreDiff": record["start.ExpScoreDiff"],
                "ExpScoreDiff_Time_Ratio": record["start.ExpScoreDiff_Time_Ratio"],
                "spread_time": record["start.spread_time"],
                "pos_team_receives_2H_kickoff": record[
                    "start.pos_team_receives_2H_kickoff"
                ],
                "is_home": record["start.is_home"],
                "period": record["period"],
            },
            "end": {
                "down": record["end.down"],
                "distance": record["end.distance"],
                "yardsToEndzone": record["end.yardsToEndzone"],
                "TimeSecsRem": record["end.TimeSecsRem"],
                "adj_TimeSecsRem": record["end.adj_TimeSecsRem"],
                "posTeamTimeouts": record["end.posTeamTimeouts"],
                "defTeamTimeouts": record["end.defPosTeamTimeouts"],
                "pos_score_diff": record["pos_score_diff_end"],
                "ExpScoreDiff": record["end.ExpScoreDiff"],
                "ExpScoreDiff_Time_Ratio": record["end.ExpScoreDiff_Time_Ratio"],
                "spread_time": record["end.spread_time"],
                "pos_team_receives_2H_kickoff": record[
                    "end.pos_team_receives_2H_kickoff"
                ],
                "is_home": record["end.is_home"],
                "period": record["period"],
            },
        }

        record["expectedPoints"] = {
            "before": record["EP_start"],
            "after": record["EP_end"],
            "added": record["EPA"],
        }

        record["winProbability"] = {
            "before": record["wp_before"],
            "after": record["wp_after"],
            "added": record["wpa"],
        }

        record["start"] = {
            "team": {
                "id": record["start.team.id"],
            },
            "pos_team": {
                "id": record["start.pos_team.id"],
                "name": record["start.pos_team.name"],
            },
            "def_pos_team": {
                "id": record["start.def_pos_team.id"],
                "name": record["start.def_pos_team.name"],
            },
            "distance": record["start.distance"],
            "yardLine": record["start.yardLine"],
            "down": record["start.down"],
            "yardsToEndzone": record["start.yardsToEndzone"],
            "homeScore": record["start.homeScore"],
            "awayScore": record["start.awayScore"],
            "pos_team_score": record["start.pos_team_score"],
            "def_pos_team_score": record["start.def_pos_team_score"],
            "pos_score_diff": record["pos_score_diff_start"],
            "posTeamTimeouts": record["start.posTeamTimeouts"],
            "defTeamTimeouts": record["start.defPosTeamTimeouts"],
            "ExpScoreDiff": record["start.ExpScoreDiff"],
            "ExpScoreDiff_Time_Ratio": record["start.ExpScoreDiff_Time_Ratio"],
            # ESPN omits these on kickoff-only payloads (first ~40s of a live game),
            # so sdv-py's frame has no such column at all -- not even a null.
            "shortDownDistanceText": record.get("start.shortDownDistanceText"),
            "possessionText": record.get("start.possessionText"),
            "downDistanceText": record.get("start.downDistanceText"),
            "posTeamSpread": record["start.pos_team_spread"],
        }

        record["end"] = {
            "team": {
                "id": record["end.team.id"],
            },
            "pos_team": {
                "id": record["end.pos_team.id"],
                "name": record["end.pos_team.name"],
            },
            "def_pos_team": {
                "id": record["end.def_pos_team.id"],
                "name": record["end.def_pos_team.name"],
            },
            "distance": record["end.distance"],
            "yardLine": record["end.yardLine"],
            "down": record["end.down"],
            "yardsToEndzone": record["end.yardsToEndzone"],
            "homeScore": record["end.homeScore"],
            "awayScore": record["end.awayScore"],
            "pos_team_score": record["end.pos_team_score"],
            "def_pos_team_score": record["end.def_pos_team_score"],
            "pos_score_diff": record["pos_score_diff_end"],
            "posTeamTimeouts": record["end.posTeamTimeouts"],
            "defPosTeamTimeouts": record["end.defPosTeamTimeouts"],
            "ExpScoreDiff": record["end.ExpScoreDiff"],
            "ExpScoreDiff_Time_Ratio": record["end.ExpScoreDiff_Time_Ratio"],
            "shortDownDistanceText": record.get("end.shortDownDistanceText"),
            "possessionText": record.get("end.possessionText"),
            "downDistanceText": record.get("end.downDistanceText"),
        }

        # remove added columns
        for k in list(record.keys()):
            if k in _BAD_COLS:
                del record[k]
                continue
            v = record[k]
            if isinstance(v, float) and not math.isfinite(v):
                record[k] = None


# league -> (processor class, name of its ESPN fetch method). The pipeline,
# box-score builder and record shape are shared by both sdv-py processors;
# only construction and the fetch differ.
_PROCESSORS = {
    "cfb": (CFBPlayProcess, "espn_cfb_pbp"),
    "nfl": (NFLPlayProcess, "espn_nfl_pbp"),
}


# A CFB game before 2014 has no names on its roster entries, so sportsdataverse-py fetches every
# athlete's Core v2 resource one by one for them (cfb_game_rosters._game_roster_entries): ~70
# requests for a 2005 game, against 3 for a current one, with no cap on their total. Each request
# is bounded (Dockerfile: 10 s x 4 tries + 20 s of waits = 60 s), but under ESPN throttling, which
# a crawl of old games brings on, 70 of them run for an hour. They all share this budget; past it,
# the remaining athletes are skipped at once and the roster keeps its ids, teams and positions.
ROSTER_BUDGET_S = 15.0


class _DeadlineSession(requests.Session):
    """A session whose requests fail fast as ESPN "no data" once `seconds` have passed.

    NoDataError is the one failure sportsdataverse's download() neither retries nor sleeps on, and
    the athlete fan-out skips an athlete on it, so an exhausted budget costs nothing more."""

    def __init__(self, seconds: float):
        super().__init__()
        self.deadline = time.monotonic() + seconds
        self.skipped = 0  # requests refused after the deadline: one per athlete left without a name

    def request(self, method, url, *args, **kwargs):
        left = self.deadline - time.monotonic()
        if left <= 0:
            self.skipped += 1
            raise NoDataError(f"roster budget of {ROSTER_BUDGET_S:.0f}s spent before {url}")
        kwargs["timeout"] = min(kwargs.get("timeout") or left, left)
        return super().request(method, url, *args, **kwargs)


def _bounded_roster(game_id: int):
    """The roster CFBPlayProcess would fetch for itself, inside ROSTER_BUDGET_S. `[]` when even the
    three team pages fail: the processor then joins names from the box score alone, instead of
    fetching the roster again with no budget."""
    if _game_roster_entries is None:
        return []
    try:
        with _DeadlineSession(ROSTER_BUDGET_S) as session:  # closed after: its pool's sockets go with it
            roster = _game_roster_entries(game_id, session=session)
        if session.skipped:
            # this payload is cached like any other (a year at the edge for a final): the log names the games
            logging.getLogger("root").warning(
                f"roster for {game_id}: budget of {ROSTER_BUDGET_S:.0f}s spent, {session.skipped} athletes left unnamed"
            )
        return roster
    except Exception as e:
        logging.getLogger("root").warning(f"roster for {game_id} not fetched in budget: {e}")
        return []


def _fill_success(plays):
    """CFBPlayProcess emits `success`; NFLPlayProcess does not. Same definition
    as nflfastR (EPA > 0) so the two leagues' play filters agree."""
    if plays and "success" not in plays[0]:
        for record in plays:
            epa = record.get("EPA")
            record["success"] = bool(
                isinstance(epa, (int, float)) and math.isfinite(epa) and epa > 0
            )


def _process_game(league: str, game_id: int, source: str | None = None):
    """Process one game. `source` is None for every request the public makes.

    Only Game on Paper's 'source-switch' path (an admin's ?source= or a pin) sends `?source=`, so
    `source is None` keeps the ESPN path -- request, response and cache key --
    exactly as it was. A named source goes through the sportsdataverse-py
    contract's dispatch, which validates the adapted summary and falls through
    the league's order with ESPN as the terminal fallback.
    """
    timings = {}
    if source is not None and source not in _source_order(league):
        return _unknown_source(league, source)
    try:
        cls, fetch_name = _PROCESSORS[league]
        # the dict itself, filled in place by stage(): a failed request still logs the stages it reached
        g.gop_meta = {"game_id": str(game_id), "league": league, "timings": timings}
        espn_logged = False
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
                _game_roster_entries is not None
                and isinstance(game, CFBPlayProcess)
                and game.join_participants
                and game.game_roster is None
            ):
                with stage(timings, "roster_fetch"):
                    game.game_roster = _bounded_roster(game_id)
            served, fallback_used, processed_game = "espn", False, None
            dispatch_prov = None
        else:
            # dispatch fetches, validates against the contract and runs the
            # processor in one call; ESPN stays the terminal fallback inside it.
            with stage(timings, "source_dispatch"):  # fetch AND processing, so not espn_fetch
                if _dispatch_game is None:
                    raise RuntimeError("football source dispatch unavailable")
                dispatched = _dispatch_game(league, game_id, source=source)
            game, processed_game = dispatched.processor, dispatched.game
            dispatch_prov = dispatched.provenance
            served = dispatch_prov["served"]
            fallback_used = dispatch_prov["fallback"]
        TEL.push(
            "upstream_log",
            {
                "service": "python",
                "target": "espn_pbp" if served == "espn" else f"{served}_pbp",
                "status": 200,
                "duration_ms": timings.get("espn_fetch_ms", timings.get("source_dispatch_ms")),
                "ok": True,
                "game_id": str(game_id),
                "error": None,
            },
        )
        espn_logged = True
        if processed_game is None:
            with stage(timings, "pipeline"):
                processed_game = game.run_processing_pipeline()

        # sportsdataverse skips the models for a final with too few (<50) or too many (>500) plays
        # (corrupt_pbp_check) and hands back the feed's plays unmodelled: nothing to page, so the
        # clean 404, not a KeyError in _reshape_records (Sentry GAMEONPAPER-3, 2006-16 partial CFB
        # games). Only when the models really were skipped: plays_frame is set on the modelled path
        # alone, and the pipeline drops admin rows, so a modelled final can end under 50 plays.
        # A game with no plays (pregame, or a final ESPN never charted) keeps its 200, as before.
        corrupt = getattr(game, "corrupt_pbp_check", None)  # test doubles lack it
        if (
            processed_game["plays"]
            and corrupt is not None
            and getattr(game, "plays_frame", None) is None
            and corrupt()
        ):
            raise NoDataError(f"{len(processed_game['plays'])} unmodelled plays: pbp too partial to model")

        _fill_success(processed_game["plays"])
        _reshape_records(processed_game["plays"])

        # Additive, and only on the flagged path: a response with no `?source=`
        # stays byte-for-byte what it is today, so the classic game page and
        # every other consumer are untouched.
        if source is not None:
            processed_game["provenance"] = _provenance(served, source, fallback_used)

        # Every block below reads the processor's enriched polars frame and is
        # fail-open, so a processor that never exposes one (NFLPlayProcess
        # before sportsdataverse-py's plays_frame landed) silently drops them.
        # Say so once per request instead of letting features vanish unlogged.
        skipped = _frameless_features(game)
        if skipped:
            logging.getLogger("root").warning(
                f"{league} processor exposed no plays_frame for {game_id}: {', '.join(skipped)} skipped"
            )

        # Both of these must precede serialization: the span swap mutates
        # processed_game, and everything after `return` is dead code -- which is
        # exactly where the DQ emit sat unnoticed until CodeRabbit flagged the
        # ordering (gop.dq_boxscore had zero rows since #192 merged).
        # StatBroadcast-style drive summary/chart. Cheap (one pass over ~25
        # drives + a few frame aggregations), so it ships on every response;
        # fail-open like everything else on this route.
        try:
            frame = getattr(game, "plays_frame", None)
            drv = _game_drives(processed_game)
            if frame is not None and drv:
                with stage(timings, "drive_summary"):
                    summary = drive_summary.create_drive_summary(
                        drv, frame,
                        frame["homeTeamId"][0], frame["awayTeamId"][0],
                    )
                if summary:
                    processed_game["driveSummary"] = summary
        except Exception as e:  # a summary must never cost the page
            logging.getLogger("root").warning(
                f"drive summary failed for {game_id}: {e}"
            )

        # Situational team stats (metrics-note inventory), same contract.
        try:
            frame = getattr(game, "plays_frame", None)
            if frame is not None:
                with stage(timings, "situational"):
                    sit = situational_stats.create_situational_stats(
                        frame, frame["homeTeamId"][0], frame["awayTeamId"][0]
                    )
                if sit:
                    processed_game["situationalStats"] = sit
        except Exception as e:  # observability must never cost a render
            logging.getLogger("root").warning(
                f"situational stats failed for {game_id}: {e}"
            )

        # Every standard window's box, drive summary, and situational slice
        # ships on every response, so the frontend switches spans in place
        # without a reload. Window-inherent sections (two-minute, middle-8,
        # pace, non-garbage, 4th-down report) stay on the full-game objects
        # only.
        try:
            with stage(timings, "span_boxes"):
                boxes = span_box.all_span_boxes(game)
            if boxes:
                processed_game["advBoxScoreSpans"] = boxes
        except Exception as e:  # a bad window must never cost the page
            logging.getLogger("root").warning(
                f"all-span boxes failed for {game_id}: {e}"
            )

        # The full-game box without garbage time (the Team Stats All /
        # Non-garbage toggle). College only: the margins are sportsdataverse-py's
        # college lines. Absent when no play is garbage time; fail-open.
        if league == "cfb":
            try:
                with stage(timings, "non_garbage"):
                    box = span_box.non_garbage_box(game)
                if box:
                    processed_game["advBoxScoreNonGarbage"] = box
            except Exception as e:  # the toggle must never cost the page
                logging.getLogger("root").warning(
                    f"non-garbage box failed for {game_id}: {e}"
                )

        # Paper Index: one who-won-on-paper share from six fitted margins
        # (python/paper_index.py; trained by tools/fit_paper_index.py).
        # Always the FULL game -- a span page still describes the whole game's
        # paper story -- and fail-open like everything else here.
        try:
            frame = getattr(game, "plays_frame", None)
            if frame is not None:
                with stage(timings, "paper_index"):
                    pidx = paper_index.compute(
                        frame, frame["homeTeamId"][0], frame["awayTeamId"][0], league=league
                    )
                if pidx:
                    processed_game["paperIndex"] = pidx
        except Exception as e:  # the index must never cost the page
            logging.getLogger("root").warning(
                f"paper index failed for {game_id}: {e}"
            )

        # Game story (how the winner won it): sdv-py's cfb_game_story / nfl_game_story on the same frame, finals
        # only; the page reads it only where the 'game-story' flag is on. Fail-open like everything else here.
        try:
            completed = bool((((processed_game.get("header") or {}).get("competitions") or [{}])[0].get("status") or {}).get("type", {}).get("completed"))
            with stage(timings, "game_story"):
                story = game_story.football(getattr(game, "plays_frame", None), league, completed)
            if story:
                processed_game["gameStory"] = story
        except Exception as e:  # the story must never cost the page
            logging.getLogger("root").warning(f"game story failed for {game_id}: {e}")

        # Drive starts in EP units (the Drives table's EP row), for the whole game
        # and every window. sportsdataverse-py ships it in the drives box
        # (sportsdataverse-py#836); until the lock moves past that merge,
        # paper_index.add_start_ep fills the rows that lack it (the drives with a
        # snap in the window, each at its real start). Fail-open like everything else here.
        try:
            frame = getattr(game, "plays_frame", None)
            if frame is not None:
                paper_index.add_start_ep(
                    (processed_game.get("advBoxScore") or {}).get("drives"), frame, league
                )
                for key, box in (processed_game.get("advBoxScoreSpans") or {}).items():
                    parsed = span_box.parse_span(key)
                    if parsed is not None and isinstance(box, dict):
                        paper_index.add_start_ep(box.get("drives"), frame, league, window=parsed[1])
        except Exception as e:  # a missing row must never cost the page
            logging.getLogger("root").warning(f"drive-start EP failed for {game_id}: {e}")

        try:
            frame = getattr(game, "plays_frame", None)
            drv_all = _game_drives(processed_game)
            if frame is not None:
                with stage(timings, "span_summaries"):  # one stage for the whole window loop
                    hid, aid = frame["homeTeamId"][0], frame["awayTeamId"][0]
                    ds_spans, sit_spans = {}, {}
                    for key, per in _SPAN_PERIODS.items():
                        parsed = span_box.parse_span(key)
                        if parsed is None:
                            continue
                        _, expr = parsed
                        try:  # one bad window must not cost the others
                            if drv_all:
                                w = drive_summary.create_drive_summary(
                                    drv_all, frame, hid, aid, periods=per
                                )
                                if w:
                                    ds_spans[key] = w
                            w = situational_stats.create_situational_stats(
                                frame, hid, aid, window_expr=expr
                            )
                            if w:
                                sit_spans[key] = w
                        except Exception as e:
                            logging.getLogger("root").warning(
                                f"span summaries window {key} failed: {e}"
                            )
                    if ds_spans:
                        processed_game["driveSummarySpans"] = ds_spans
                    if sit_spans:
                        processed_game["situationalStatsSpans"] = sit_spans
        except Exception as e:  # a bad window must never cost the page
            logging.getLogger("root").warning(
                f"all-span summaries failed for {game_id}: {e}"
            )

        # Data-quality signal on every response (python/qa.py): the packaged
        # per-game gate when the pin carries it, plus the live-poll rules while
        # the game is running. Additive and fail-open -- a null `qa` is a
        # documented state (docs/qa-payload.md), an exception here is not
        # allowed to cost the page, and the classic twin never reads it.
        try:
            with stage(timings, "qa"):
                processed_game["qa"] = qa.build(
                    game, processed_game, league, game_id,
                    provenance=dispatch_prov, sdv_version=_SDV_VERSION, sdv_sha=_SDV_SHA,
                )
            # ...and onto this request's telemetry row, so the route timing and
            # the quality of what it served are one sample rather than two
            # datasets. Inside the same guard: flattening the verdict is still
            # observability, so it must not be the one qa step that can 500.
            g.gop_meta = {**getattr(g, "gop_meta", {}), **qa.telemetry_fields(processed_game["qa"])}
        except Exception as e:  # observability must never cost a render
            logging.getLogger("root").warning(f"qa summary failed for {game_id}: {e}")
            processed_game.setdefault("qa", None)

        try:
            # the DQ tables are ESPN's baseline (latest rows per game): an admin's render from another
            # source must not replace it
            if served == "espn":
                _emit_dq(game_id, game, processed_game)
        except Exception as e:  # observability must never cost a render
            logging.getLogger("root").warning(f"dq emit failed for {game_id}: {e}")

        # When this payload was built: the game page's "Updated" line ('game-updated-stamp') and the
        # WP image's footer read it. A cached copy keeps its build time, which is what the line means.
        processed_game["updatedAt"] = dt.now(tz.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        with stage(timings, "serialize"):
            body_bytes = orjson.dumps(
                processed_game,
                default=_orjson_default,
                option=orjson.OPT_SERIALIZE_NUMPY | orjson.OPT_NON_STR_KEYS,
            )
        response = Response(body_bytes, mimetype="application/json")
        # timings["total"] = time.perf_counter() - request_start
        # response.headers["Server-Timing"] = _server_timing_header(timings)
        response.headers["X-Result-Cache"] = "MISS"
        # _emit_metrics(timings, gameId, 200)
        return response, 200
    except AssetFetchError as e:
        # the fetch FAILED (an ESPN outage, a rate limit): the answer is unknown, not a bug here, so no
        # 500 and stack trace. 503 + Retry-After as the basketball route answers: the Worker holds an older
        # copy 5 minutes, not the hour it holds one after a 500. X-GOP-No-Retry: sdv-py already retried
        # ESPN, so the Worker's busy retry would only hold a heavy worker 4 more times per render.
        logging.getLogger("root").warning(f"{league} {game_id}: ESPN fetch failed: {e}")
        if not locals().get("espn_logged"):
            TEL.push(
                "upstream_log",
                {
                    "service": "python",
                    "target": "espn_pbp",
                    "status": None,
                    "duration_ms": timings.get("espn_fetch_ms", timings.get("source_dispatch_ms")),
                    "ok": False,
                    "game_id": str(game_id),
                    "error": ("AssetFetchError: %s" % (e,))[:500],
                },
            )
        g.gop_meta = {**getattr(g, "gop_meta", {}), "render_outcome": "failed"}
        resp = jsonify({"status": "bad", "message": "ESPN is unavailable. Try again shortly."})
        resp.headers["Retry-After"] = "5"
        resp.headers["X-GOP-No-Retry"] = "1"
        return resp, 503
    except KeyError as e:
        logging.getLogger("root").error(
            "Error while processing PBP on Python side, threw 404: %r (%s)" % (e, e)
        )
        if not locals().get("espn_logged"):  # fetch itself failed; don't double-count
            TEL.push(
                "upstream_log",
                {
                    "service": "python",
                    "target": "espn_pbp",
                    "status": None,
                    "duration_ms": timings.get("espn_fetch_ms", timings.get("source_dispatch_ms")),
                    "ok": False,
                    "game_id": str(game_id),
                    "error": ("KeyError: %r" % (e,))[:500],
                },
            )
        TEL.log_error(
            "ESPN payload malformed (KeyError: %r)" % (e,),
            path=request.path,
            game_id=str(game_id),
        )
        g.gop_meta = {**getattr(g, "gop_meta", {}), "render_outcome": "failed"}
        return jsonify(
            {
                "status": "bad",
                "message": "ESPN payload is malformed. Data not available.",
            }
        ), 404
    except NoDataError as e:
        # sportsdataverse's "nothing to build": ESPN has no game, or a placeholder (TBD) competitor
        # before a bowl's teams are set. A clean 404, as the basketball route's; a 500 here is a 503
        # game page (routes/game.ts), and a TBD-vs-TBD bowl preview is not an outage.
        logging.getLogger("root").info(f"{league} {game_id}: no data to process: {e}")
        if not locals().get("espn_logged"):  # raised by the fetch itself: ESPN answered, with no game
            TEL.push(
                "upstream_log",
                {
                    "service": "python",
                    "target": "espn_pbp",
                    "status": 404,
                    "duration_ms": timings.get("espn_fetch_ms", timings.get("source_dispatch_ms")),
                    "ok": True,
                    "game_id": str(game_id),
                    "error": None,
                },
            )
        g.gop_meta = {**getattr(g, "gop_meta", {}), "render_outcome": "failed"}
        return jsonify({"status": "bad", "message": "No data available for this game."}), 404
    except Exception as e:
        # Every source in the order failed, ESPN included. That is the same
        # condition the ESPN path reports as a clean 404 (the KeyError branch
        # above) -- a game id nothing has data for, or an upstream outage. It
        # is not a bug in this service, so it must not write a stack trace to
        # the error log or answer 500.
        if _ALL_SOURCES_FAILED is not None and isinstance(e, _ALL_SOURCES_FAILED):
            g.gop_meta = {**getattr(g, "gop_meta", {}), "render_outcome": "failed"}
            return jsonify(
                {"status": "bad", "message": "No source could produce this game."}
            ), 404
        logging.getLogger("root").error(
            "Error while processing PBP on Python side, threw 500: %r (%s)" % (e, e)
        )
        import traceback

        traceback.print_tb(e.__traceback__)
        TEL.log_error(
            str(e),
            stack="".join(traceback.format_tb(e.__traceback__))[:4000],
            path=request.path,
            game_id=str(game_id),
        )
        g.gop_meta = {**getattr(g, "gop_meta", {}), "render_outcome": "failed"}
        return jsonify(
            {"status": "bad", "message": "Unknown error occurred, check logs."}
        ), 500


@app.route("/cfb/<int:game_id>/process", methods=["GET"])
@require_auth_token
@live_games_capped
@one_heavy_at_a_time
@old_games_capped
def process(game_id: int):
    return _process_game("cfb", game_id, request.args.get("source"))


@app.route("/nfl/<int:game_id>/process", methods=["GET"])
@require_auth_token
@live_games_capped
@one_heavy_at_a_time
@old_games_capped
def process_nfl(game_id: int):
    return _process_game("nfl", game_id, request.args.get("source"))


# Basketball leagues the processor serves, one /<league>/<id>/process rule each. Deliberately not in _PROCESSORS
# (those are the football *PlayProcess classes with participants knobs): the football routes are untouched.
# module/fetch/helper name the sdv-py ESPN fetch and parse; frames_kwargs is what game_page_frames is called with
# (the NBA uses its defaults).
BASKETBALL_PROCESSORS: dict[str, dict[str, Any]] = {
    "nba": {"module": "sportsdataverse.nba.nba_pbp", "fetch": "espn_nba_pbp", "helper": "helper_nba_pbp", "frames_kwargs": {}},
    "wnba": {"module": "sportsdataverse.wnba.wnba_pbp", "fetch": "espn_wnba_pbp", "helper": "helper_wnba_pbp", "frames_kwargs": {"league": "wnba"}},
    "mbb": {"module": "sportsdataverse.mbb.mbb_pbp", "fetch": "espn_mbb_pbp", "helper": "helper_mbb_pbp", "frames_kwargs": {"league": "mbb"}},
    "wbb": {"module": "sportsdataverse.wbb.wbb_pbp", "fetch": "espn_wbb_pbp", "helper": "helper_wbb_pbp", "frames_kwargs": {"league": "wbb"}},
}


def _regulation_periods(summary: dict) -> int | None:
    """ESPN's per-game regulation (4 quarters, 2 halves) from the summary's top-level `format`."""
    try:
        periods = ((summary.get("format") or {}).get("regulation") or {}).get("periods")
        return int(periods) if periods is not None else None
    # AttributeError: a non-dict `format` / `format.regulation` is "unknown", not a whole-game 500
    except (TypeError, ValueError, AttributeError):
        return None


def _process_basketball(league: str, game_id: int, source: str | None = None):
    """One game for the Astro basketball game page: sdv-py's game_page_frames as JSON.

    The id converter bounds the id to 6-12 digits, so a malformed id 404s before any ESPN call
    (and cannot overflow polars' i32 downstream).

    `source` follows the football routes: None (every public request) is the ESPN path, byte for
    byte; `espn` is that path plus a `provenance` block; any other value must be in the
    contract's registry (else 400) and goes through sdv-py's basketball dispatch, which validates
    the adapted summary and falls through to ESPN. Nothing answering means 404.
    """
    if source is not None and source not in _source_order(league):
        return _unknown_source(league, source)
    import importlib

    from sportsdataverse.nba.nba_game_page import game_page_frames

    from nba_game import build_payload
    from shot_cells import league_shot_cells

    spec = BASKETBALL_PROCESSORS[league]
    pbp_module = importlib.import_module(spec["module"])
    fetch_pbp, parse_pbp = getattr(pbp_module, spec["fetch"]), getattr(pbp_module, spec["helper"])  # looked up per call: tests monkeypatch them
    timings: dict = {}
    g.gop_meta = {"game_id": str(game_id), "league": league, "timings": timings}  # filled in place by stage()
    log = logging.getLogger("root")
    target = spec["fetch"]  # the dispatched path renames it after the source that served

    def upstream(ok: bool, status, error=None):
        TEL.push(
            "upstream_log",
            {
                "service": "python",
                "target": target,
                "status": status,
                "duration_ms": timings.get("espn_fetch_ms", timings.get("source_dispatch_ms")),
                "ok": ok,
                "game_id": str(game_id),
                "error": error,
            },
        )

    def failed(body, code):
        g.gop_meta = {**g.gop_meta, "render_outcome": "failed"}
        return jsonify(body), code

    fetched = False
    served = "espn"  # the dispatched path overwrites it once a source has produced the game
    try:
        if source is None or source == "espn":
            with stage(timings, "espn_fetch"):
                summary = fetch_pbp(game_id, raw=True)  # the one ESPN fetch; keys defaulted, nothing parsed
            fetched = True
            upstream(True, 200)
            if not summary.get("plays"):  # tip-off not yet: ESPN has the shell but no plays
                return failed({"status": "bad", "message": "No plays available for this game yet."}, 404)
            with stage(timings, "parse"):
                final = parse_pbp(game_id, summary)  # the rest of espn_nba_pbp; errors here are real bugs
            with stage(timings, "process"):
                # BB-D40's expected points: the league's as-of shot cells (None when unreadable: the columns stay null)
                frames = game_page_frames(final, **spec["frames_kwargs"], shot_cells=league_shot_cells(league))
            served, fallback_used, regulation = "espn", False, _regulation_periods(summary)
        else:
            # fetch, contract check, parse and frames in one call, ESPN the terminal fallback; a game
            # with no plays yet fails the contract everywhere and lands in the 404 below
            with stage(timings, "source_dispatch"):  # fetch, parse and frames, so not espn_fetch
                if _bb_dispatch_game is None:
                    raise RuntimeError("basketball source dispatch unavailable")
                dispatched = _bb_dispatch_game(league, game_id, source=source)
            final, frames = dispatched.final, dispatched.frames
            served, fallback_used = dispatched.provenance["served"], dispatched.provenance["fallback"]
            target = spec["fetch"] if served == "espn" else f"{served}_{league}_pbp"
            fetched = True
            upstream(True, 200)
            regulation = _regulation_periods(final)  # helper_<league>_pbp carries `format` through
        with stage(timings, "payload"):
            payload = build_payload(game_id, final, frames, regulation)
        if source is not None:  # additive, so the public (no-`source`) payload is unchanged
            payload["provenance"] = _provenance(served, source, fallback_used)
        g.gop_meta = {**g.gop_meta, "render_outcome": "ok"}
        with stage(timings, "serialize"):
            body = orjson.dumps(
                payload, default=_orjson_default, option=orjson.OPT_SERIALIZE_NUMPY | orjson.OPT_NON_STR_KEYS
            )
        response = Response(body, mimetype="application/json")
        response.headers["X-Result-Cache"] = "MISS"
        return response, 200
    except NoDataError as e:  # ESPN answered 404: a clean "nothing here", not a bug in this service
        if not fetched:
            upstream(True, 404)
        log.info("%s %s: ESPN has no data: %s", league, game_id, e)
        return failed({"status": "bad", "message": "No data available for this game."}, 404)
    except AssetFetchError as e:  # the fetch FAILED (rate limit, outage): answer unknown, not a stack trace
        upstream(False, None, ("AssetFetchError: %s" % (e,))[:500])
        log.warning("%s %s: ESPN fetch failed: %s", league, game_id, e)
        # 503 + Retry-After, not 502: nginx rewrites a 502 into its own "backend unavailable" 503 (losing this
        # body), and the Worker retries only a 503 (resources/python.ts requestProcessor)
        resp, code = failed({"status": "bad", "message": "ESPN is unavailable. Try again shortly."}, 503)
        resp.headers["Retry-After"] = "5"
        resp.headers["X-GOP-No-Retry"] = "1"  # sdv-py already retried ESPN: no Worker busy retry (python.ts)
        return resp, code
    except KeyError as e:
        # 502, not the football routes' 404: the page reads a basketball 404 as "no plays yet" and would
        # cache a pregame page for a live game; a garbled payload is an unknown, so it is not cached
        who = "ESPN" if served == "espn" else served  # a dispatched alternate is named, never blamed on ESPN
        log.error("%s %s: malformed %s payload, threw 502: %r", league, game_id, who, e)
        if not fetched:
            upstream(False, None, ("KeyError: %r" % (e,))[:500])
        TEL.log_error("%s payload malformed (KeyError: %r)" % (who, e), path=request.path, game_id=str(game_id))
        return failed({"status": "bad", "message": "%s payload is malformed. Data not available." % who}, 502)
    except Exception as e:  # noqa: BLE001 - the Worker renders an error page from the 500
        if _ALL_SOURCES_FAILED is not None and isinstance(e, _ALL_SOURCES_FAILED):
            # no source has this game, ESPN included: a clean "nothing here", as on the football routes
            log.info("%s %s: no source produced the game: %s", league, game_id, e)
            target = f"{source}_{league}_pbp"  # the request, not just ESPN; the error lists every source tried
            upstream(False, None, str(e)[:500])  # the per-source errors, so an outage is visible
            return failed({"status": "bad", "message": "No source could produce this game."}, 404)
        import traceback

        log.error("%s %s: processing failed, threw 500: %r", league, game_id, e)
        TEL.log_error(
            str(e),
            stack="".join(traceback.format_tb(e.__traceback__))[:4000],
            path=request.path,
            game_id=str(game_id),
        )
        return failed({"status": "bad", "message": "Unknown error occurred, check logs."}, 500)


for _league in BASKETBALL_PROCESSORS:
    app.add_url_rule(
        f"/{_league}/<int(min=100000,max=999999999999):game_id>/process",
        endpoint=f"process_{_league}",
        view_func=require_auth_token(live_games_capped(one_heavy_at_a_time(
            lambda game_id, _lg=_league: _process_basketball(_lg, game_id, request.args.get("source"))
        ))),
        methods=["GET"],
    )
    app.add_url_rule(
        f"/{_league}/<int(min=100000,max=999999999999):game_id>/sources",
        endpoint=f"sources_{_league}",
        view_func=require_auth_token(lambda game_id, _lg=_league: _sources(_lg, game_id)),
        methods=["GET"],
    )


def _sources(league: str, game_id: int):
    """The sources this deploy can process `league` from, in failover order.

    The list IS the contract's registry -- nothing here enumerates sources, so
    a pin that carries a new adapter starts offering it with no change to this
    file or to Game on Paper. A pin older than the contract has no registry at
    all and this answers ESPN alone, which is exactly what `?source=` accepts.

    Deliberately does NOT probe availability: asking every source whether it
    holds this game would be one upstream fetch per source per page render.
    The game id is in the path for the id-map resolution the contract does not
    expose yet (a follow-up), and so the route reads like /process beside it.

    `game_id` is echoed for the same reason, and echoing it is what makes the
    caller's cache key per game rather than per league -- one entry per game
    per deploy instead of one per league. That is the right key for the body as
    it stands, and the right key once the id map lands and the body genuinely
    varies per game. Drop the echo (and go back to a per-league key) only if
    that follow-up is abandoned.
    """
    return jsonify(
        {
            "league": league,
            "game_id": game_id,
            "sources": list(_source_order(league)),
            "contract_version": _SDV_VERSION,
            "contract_sha": _SDV_SHA,
        }
    )


@app.route("/cfb/<int:game_id>/sources", methods=["GET"])
@require_auth_token
def sources(game_id: int):
    return _sources("cfb", game_id)


@app.route("/nfl/<int:game_id>/sources", methods=["GET"])
@require_auth_token
def sources_nfl(game_id: int):
    return _sources("nfl", game_id)


# Where a card may fetch team art from: the site's own (astro SPECIAL_IMAGES, e.g.
# UGA and GT) and ESPN's CDN. The URLs arrive as request parameters, so this list is
# what stops the API being pointed at anything else (internal addresses included):
# https only, no credentials or ports, and no redirects followed off the list.
LOGO_HOSTS = {"gameonpaper.com", "a.espncdn.com"}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


_LOGO_OPENER = urllib.request.build_opener(_NoRedirect)


def _logo_fetch(url):
    """A team logo from an allowed host, or None (the card prints the abbreviation)."""
    try:
        u = urllib.parse.urlsplit(url)
        if (
            u.scheme != "https"
            or u.hostname not in LOGO_HOSTS
            or u.port is not None
            or u.username
            or u.password
        ):
            return None
        with _LOGO_OPENER.open(url, timeout=3) as resp:
            return resp.read(2_000_000)
    except Exception:
        return None


_CARD_BODY_MAX = 4_000_000  # a game's slimmed plays are tens of KB

# What the card reads from ESPN (header, gameInfo), per (league, game_id). A final game's does not change,
# so it is kept for _CARD_FINAL_TTL_S: image crawlers render one game's card many times (2.8 renders a game
# on 2026-12-02, up to 9.4k renders an hour), and one ESPN fetch each is what got these IPs a 403 at
# site.api.espn.com. A failed fetch is kept for _CARD_MISS_TTL_S, so a burst on a game ESPN refuses
# costs one fetch, not one per render. Both apply to a card asked for as final, the crawlers' case: a pre or live
# card is fetched on every render with the usual retries, as before, and a fresh fetch that finds the game not
# completed drops any final entry, so the 409 below still catches ESPN taking a "final" back.
# ponytail: one dict per gunicorn worker, emptied when the worker recycles (gunicorn.conf.py: hours, or sooner on memory), and a
# fetch still in flight is not shared (the Worker warms both variants at once); a shared store if that matters.
_CARD_FINAL_TTL_S = 6 * 3600.0
_CARD_MISS_TTL_S = 60.0
_CARD_CACHE_MAX = 512  # ~55 KB an entry in memory: ~28 MB a worker
# every status download() retries except 403: a refused host is not asked again (download() still tries the
# other ESPN Site API host once, sportsdataverse-py#1476), the usual retries for blips
_CARD_RETRY_STATUSES = frozenset({408, 429, 500, 502, 503, 504})
_card_summaries: dict[tuple[str, int], tuple[float, dict | None]] = {}
_card_summaries_lock = threading.Lock()
_card_clock = time.monotonic  # the tests move it


def _card_summary(league: str, game_id: int, final: bool):
    """ESPN's header and gameInfo for the card, or None when ESPN has no such game or the fetch failed.

    `final` is the state the Worker asked for: only then is a cached entry used or a failure kept."""
    key = (league, game_id)
    with _card_summaries_lock:
        hit = _card_summaries.get(key) if final else None
    if hit is not None and hit[0] > _card_clock():
        return hit[1]
    cls, fetch_name = _PROCESSORS[league]
    try:
        game = cls(gameId=game_id)
        game.join_participants = False  # the card draws no participants
        setattr(game, "resolve_missing", False)  # optional hook read via getattr by sdv-py
        # a final card's 403 is not retried on the same host (backoff only adds load); download() asks the twin once
        summary = getattr(game, fetch_name)(**({"retry_statuses": _CARD_RETRY_STATUSES} if final else {}))
    except Exception as e:
        logging.getLogger("root").warning(f"card: ESPN fetch failed for {league} {game_id}: {e!r}")
        summary = None
    competitions = ((summary or {}).get("header") or {}).get("competitions")
    summary = {"header": summary["header"], "gameInfo": summary.get("gameInfo")} if summary and competitions else None
    completed = bool(competitions) and ((competitions[0].get("status") or {}).get("type") or {}).get("completed") is True
    ttl = _CARD_FINAL_TTL_S if completed else (_CARD_MISS_TTL_S if final and summary is None else 0.0)
    if summary is not None and not completed:
        with _card_summaries_lock:
            _card_summaries.pop(key, None)  # ESPN no longer calls it final
    if ttl:
        with _card_summaries_lock:
            _card_summaries.pop(key, None)
            while len(_card_summaries) >= _CARD_CACHE_MAX:
                _card_summaries.pop(next(iter(_card_summaries)))  # the oldest entry
            _card_summaries[key] = (_card_clock() + ttl, summary)
    return summary


def _card(league: str, game_id: int):
    """The game's 1200x630 share card (share_card.py) as a PNG.

    The Worker names the state it read from ESPN (`pre|live|final`) and the
    variant (`full|spoilerfree`); a pregame card may carry GOP's projection
    (`proj_margin`, home-relative points, and `proj_wp`, the home side's win
    probability). A played game's POST body carries what the page already processed
    (`plays`, `paperIndex`): the Worker takes it from the page's cached `/process`,
    so a card costs drawing and never a second play-by-play run. The PNG's caching is the
    Worker's: this route draws every call, and keeps only a final game's ESPN header (_card_summary).
    """
    state, variant = request.args.get("state"), request.args.get("variant", "full")
    if state not in share_card.STATES or variant not in share_card.VARIANTS:
        return jsonify(
            {
                "status": "bad",
                "message": "state is pre|live|final, variant full|spoilerfree",
            }
        ), 400
    projection = None
    try:
        if request.args.get("proj_margin") is not None:
            wp = request.args.get("proj_wp")
            projection = {
                "margin": float(request.args["proj_margin"]),
                "homeWinProb": float(wp) if wp is not None else None,
            }
    except ValueError:
        return jsonify(
            {"status": "bad", "message": "proj_margin / proj_wp must be numbers"}
        ), 400

    page = request.get_json(silent=True) if request.method == "POST" else None
    if request.method == "POST" and (
        request.content_length is None
        or request.content_length > _CARD_BODY_MAX
        or not isinstance(page, dict)
        or not (
            isinstance(page.get("plays", []), list)
            and all(isinstance(p, dict) for p in page.get("plays", []))
            and isinstance(page.get("paperIndex", {}), dict)
        )
    ):
        return jsonify({"status": "bad", "message": "body is {plays: [..], paperIndex: {..}}"}), 400

    summary = _card_summary(league, game_id, final=state == "final")
    if summary is None:
        return jsonify({"status": "bad", "message": "unknown game"}), 404
    # The Worker read the state from its own ESPN fetch. Across a transition (or a
    # stale copy) the two can disagree, and a live game drawn as final would be
    # cached for a year: refuse, and the Worker serves an uncached error instead.
    status = (summary["header"]["competitions"][0].get("status") or {}).get("type") or {}
    actual = "final" if status.get("completed") is True else ("live" if status.get("state") == "in" else "pre")
    if actual != state:
        return jsonify({"status": "bad", "message": f"ESPN says {actual}, not {state}"}), 409

    card = {
        "header": summary["header"],  # shared by every render of a final game: render must not change it
        "gameInfo": summary.get("gameInfo"),
        "projection": projection,
        # the Worker resolves each side's art (astro utils/shareTags.ts cardLogoUrl)
        "logos": {side: request.args.get(f"{side}_logo") for side in ("home", "away")},
    }
    # the page's own processed plays; a card without them draws without the chart
    for key in ("plays", "paperIndex"):
        if state != "pre" and page and page.get(key):
            card[key] = page[key]
    try:
        png = share_card.render(card, league, state, variant, _logo_fetch, dt.now(tz.utc))
    except Exception as e:  # not a 401: require_auth_token answers that for any raise
        logging.getLogger("root").error(f"card: render failed for {league} {game_id}: {e!r}")
        return jsonify({"status": "bad", "message": "card render failed"}), 500
    return Response(png, mimetype="image/png")


@app.route("/cfb/<int:game_id>/card.png", methods=["GET", "POST"])
@require_auth_token
def card(game_id: int):
    return _card("cfb", game_id)


@app.route("/nfl/<int:game_id>/card.png", methods=["GET", "POST"])
@require_auth_token
def card_nfl(game_id: int):
    return _card("nfl", game_id)


def _bball_card_body_ok(body) -> TypeGuard[dict[str, Any]]:
    if not isinstance(body, dict):
        return False
    plays = body.get("plays", [])
    return (
        all(isinstance(body.get(side), dict) for side in ("home", "away"))
        and isinstance(plays, list)
        and all(isinstance(p, list) and len(p) == 3 for p in plays)
    )


def _card_basketball(league: str, game_id: int):
    """'bball-share-card' (preview): a basketball game's 1200x630 card (share_card.render_basketball) as a PNG.

    Live or final only (`state`). The POST body is everything the card draws, built by the Worker from the game the
    page renders (astro basketball/shareCard.ts), so this route reads nothing itself: no ESPN, no play-by-play run.
    Caching is the Worker's.
    """
    state = request.args.get("state")
    if state not in ("live", "final"):
        return jsonify({"status": "bad", "message": "state is live|final"}), 400
    variant = request.args.get("variant", "full")
    if variant not in share_card.VARIANTS:
        return jsonify({"status": "bad", "message": "variant is full|spoilerfree"}), 400
    body = request.get_json(silent=True)
    if request.content_length is None or request.content_length > _CARD_BODY_MAX or not _bball_card_body_ok(body):
        return jsonify({"status": "bad", "message": "body is {home: {..}, away: {..}, plays: [[period, wp, secs], ..]}"}), 400
    try:
        png = share_card.render_basketball(body, league, state, _logo_fetch, dt.now(tz.utc), variant=variant)
    except Exception as e:  # not a 401: require_auth_token answers that for any raise
        logging.getLogger("root").error(f"card: render failed for {league} {game_id}: {e!r}")
        return jsonify({"status": "bad", "message": "card render failed"}), 500
    return Response(png, mimetype="image/png")


for _league in BASKETBALL_PROCESSORS:
    app.add_url_rule(
        f"/{_league}/<int(min=100000,max=999999999999):game_id>/card.png",
        endpoint=f"card_{_league}",
        view_func=require_auth_token(lambda game_id, _lg=_league: _card_basketball(_lg, game_id)),
        methods=["POST"],
    )


def _bball_series_body_ok(body) -> TypeGuard[dict[str, Any]]:
    if not isinstance(body, dict) or not all(isinstance(body.get(s), dict) for s in ("a", "b")):
        return False
    games = body.get("games", [])
    return isinstance(games, list) and len(games) <= 7 and all(isinstance(g, dict) for g in games)


def _card_basketball_series(league: str, series_id: str):
    """'bball-series' (preview): a playoff series' 1200x630 card (share_card.render_basketball_series) as a PNG.

    `variant` is full or spoilerfree. The POST body is every string the card draws, built by the Worker from the
    producer's playoff_series_games rows (astro basketball/seriesCard.ts), so this route reads nothing itself.
    """
    if not re.fullmatch(r"\d{4}-\d{1,9}-\d{1,9}", series_id):
        return jsonify({"status": "bad", "message": "a series id is {season}-{team id}-{team id}"}), 404
    variant = request.args.get("variant", "full")
    if variant not in share_card.VARIANTS:
        return jsonify({"status": "bad", "message": "variant is full|spoilerfree"}), 400
    body = request.get_json(silent=True)
    if request.content_length is None or request.content_length > _CARD_BODY_MAX or not _bball_series_body_ok(body):
        return jsonify({"status": "bad", "message": "body is {a: {..}, b: {..}, games: [{label, a, b, winner}, ..]}"}), 400
    try:
        png = share_card.render_basketball_series(body, league, variant, _logo_fetch)
    except Exception as e:  # not a 401: require_auth_token answers that for any raise
        logging.getLogger("root").error(f"card: render failed for {league} series {series_id}: {e!r}")
        return jsonify({"status": "bad", "message": "card render failed"}), 500
    return Response(png, mimetype="image/png")


for _league in ("nba", "wnba"):
    app.add_url_rule(
        f"/{_league}/series/<series_id>/card.png",
        endpoint=f"series_card_{_league}",
        view_func=require_auth_token(lambda series_id, _lg=_league: _card_basketball_series(_lg, series_id)),
        methods=["POST"],
    )


def _bball_stats_body_ok(body) -> TypeGuard[dict[str, Any]]:
    if not isinstance(body, dict) or not isinstance(body.get("title"), str) or not isinstance(body.get("team"), dict):
        return False
    tiles = body.get("tiles", [])
    return isinstance(tiles, list) and len(tiles) <= 4 and all(
        isinstance(t, dict) and isinstance(t.get("value"), str) and isinstance(t.get("label"), str) for t in tiles
    )


def _card_basketball_stats(league: str, kind: str, subject_id: int):
    """'bball-share-card' (preview): a basketball player or team page's 1200x630 card (share_card.render_basketball_stats).

    The POST body is every string the card draws, built by the Worker from the producer's season row (astro
    basketball/statCard.ts), so this route reads nothing itself. Caching is the Worker's.
    """
    body = request.get_json(silent=True)
    if request.content_length is None or request.content_length > _CARD_BODY_MAX or not _bball_stats_body_ok(body):
        return jsonify({"status": "bad", "message": "body is {title, team: {..}, tiles: [{value, label, rank}, ..]}"}), 400
    try:
        png = share_card.render_basketball_stats(body, league, _logo_fetch)
    except Exception as e:  # not a 401: require_auth_token answers that for any raise
        logging.getLogger("root").error(f"card: render failed for {league} {kind} {subject_id}: {e!r}")
        return jsonify({"status": "bad", "message": "card render failed"}), 500
    return Response(png, mimetype="image/png")


for _league in BASKETBALL_PROCESSORS:
    app.add_url_rule(
        f"/{_league}/<any(players,team):kind>/<int(min=1,max=999999999999):subject_id>/card.png",
        endpoint=f"stats_card_{_league}",
        view_func=require_auth_token(lambda kind, subject_id, _lg=_league: _card_basketball_stats(_lg, kind, subject_id)),
        methods=["POST"],
    )


@app.route("/cfb/playoff/projection", methods=["POST"])
@require_auth_token
def playoff_projection_route():
    # the site posts the season's Data API schedule + team summaries and the pregame
    # model constants it prices games with; the answer is cached on its side
    try:
        return jsonify(playoff_projection.project_once(request.get_json(force=True)))
    except (KeyError, TypeError, ValueError) as e:
        logging.getLogger("root").error(f"playoff projection: bad payload: {e!r}")
        return jsonify({"status": "bad", "message": "bad payload"}), 400


def _sdv_identity():
    try:
        with open(
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "sdv_py_sha.txt")
        ) as f:
            sha = f.read().strip() or None
    except Exception:
        sha = None
    try:
        from importlib.metadata import version

        ver = version("sportsdataverse")
    except Exception:
        ver = None
    return ver, sha


_SDV_VERSION, _SDV_SHA = _sdv_identity()


def _emit_dq(game_id, game, processed_game):
    header = (
        (getattr(game, "json", None) or {}).get("header")
        or processed_game.get("header")
        or {}
    )
    TEL.push("game_meta", dq.build_game_meta_row(header, game_id))
    status = ((header.get("competitions") or [{}])[0].get("status") or {}).get(
        "type"
    ) or {}
    if status.get("completed") is True:
        league = (getattr(g, "gop_meta", None) or {}).get("league", "cfb")
        for row in dq.build_dq_rows(processed_game, game_id, _SDV_VERSION, _SDV_SHA, league=league):
            TEL.push("dq_boxscore", row)


@app.route("/healthcheck", methods=["GET"])
def healthcheck():
    # Report exactly which sportsdataverse-py is running. The image resolves
    # main at build time (see python/Dockerfile), so the version string alone
    # cannot distinguish two builds; the SHA the builder recorded can.
    sha = None
    try:
        with open(
            os.path.join(os.path.dirname(os.path.abspath(__file__)), "sdv_py_sha.txt")
        ) as fh:
            sha = fh.read().strip() or None
    except OSError:
        pass
    try:
        from importlib.metadata import version

        sdv_version = version("sportsdataverse")
    except Exception:
        sdv_version = None
    return jsonify(
        {"status": "ok", "sportsdataverse": {"version": sdv_version, "sha": sha}}
    )


if __name__ == "__main__":
    app.run(port=7000, debug=False, host="0.0.0.0")
