"""R2 precompute of settled finals: fill `processed/g{CACHE_GENERATION}/{league}/{id}.json.gz` before crawlers do.

The Worker's /admin/api/packs does the work (astro/src/pages/admin/api/packs.ts): for each id it keeps a copy this
processor wrote, else runs /process through the API and writes the payload to R2. One request runs its ids one at a
time, so `--lanes` is how many processor workers this holds. Run it in the quiet hours, newest season first:

  ADMIN_USER=... ADMIN_PASS=... SDV_API_KEY=... PYTHONUNBUFFERED=1 \
    python -I tools/build_packs.py --leagues cfb,nfl --seasons 2026-2004 --window 07-10,13-16 >> build_packs.log 2>&1

Pass 1 builds the missing copies (each one a crawler would otherwise compute on the page's clock), every season newest
first; pass 2 rebuilds the stale ones (another processor wrote them; pages keep serving them meanwhile). The manifest
(`--out`/manifest-<league>-<season>.json) is what this run decided was final, and what each game's copy is now: a
settled final is `completed` and kicked off two days ago or more, as the page's isSettledFinal. `--dry-run` only
reports coverage (the per-league launch gate). R2 is the state: a stopped run started again asks what each copy is and
goes on from there.
Rate knobs are flags only (lanes, batch, window); the admin API also caps basic auth at 10 requests a minute per IP.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

DATA_API = os.environ.get("SDV_DATA_API_URL", "https://data.sportsdataverse.org")
SETTLED_AFTER = dt.timedelta(days=2)
# per league: schedule query, the id column, and how a row says when it started and whether it is over
SCHEDULE = {
    # FBS-involved games: the ones with ESPN play-by-play (all-division rows mostly have none)
    "cfb": (
        {
            "fbs_participant": "true",
            "select": "game_id,start_date,completed",
            "limit": "10000",
        },
        lambda r: r["game_id"],
        lambda r: r["start_date"],
        lambda r: r["completed"] is True,
    ),
    "nfl": (
        {"select": "espn,gameday,away_score", "limit": "1000"},
        lambda r: r["espn"],
        # gameday is a US date with no time: the next UTC midnight is past any kickoff on it, so a Sunday-night game
        # is not called settled before the page's isSettledFinal would
        lambda r: f"{dt.date.fromisoformat(r['gameday']) + dt.timedelta(days=1)}T00:00:00Z" if r.get("gameday")
        else None,
        lambda r: r["away_score"] is not None,
    ),
}
STATUS_CHUNK = 200  # ids per dry-run request (R2 heads only)
MIN_GAP_S = 7.0  # between request starts, all lanes together: under the admin API's 10 basic-auth calls a minute

_lock = threading.Lock()
_last_start = [0.0]
STOP = threading.Event()  # Ctrl-C or a refused login: every wait below ends early on it


class Stop(Exception):
    """Raised by packs() once STOP is set, so a lane ends instead of sending another request."""


def log(msg: str) -> None:
    print(f"{dt.datetime.now(dt.UTC):%Y-%m-%dT%H:%M:%SZ} {msg}", flush=True)


def get_json(
    url: str, headers: dict, body: dict | None = None, timeout: float = 120
) -> dict:
    req = urllib.request.Request(
        url,
        data=json.dumps(body).encode() if body is not None else None,
        headers={
            **headers,
            "content-type": "application/json",
            "user-agent": "gop-build-packs",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def settled_finals(league: str, season: int, key: str, now: dt.datetime) -> list[dict]:
    params, gid, start, done = SCHEDULE[league]
    q = urllib.parse.urlencode({**params, "season": str(season)})
    rows = get_json(
        f"{DATA_API}/v1/{league}/schedule?{q}", {"Authorization": f"Bearer {key}"}
    ).get("data", [])
    out = []
    for r in rows:
        game_id, kickoff = gid(r), start(r)
        if not game_id or not kickoff:
            continue
        ko = dt.datetime.fromisoformat(kickoff.replace("Z", "+00:00"))
        if ko.tzinfo is None:
            ko = ko.replace(tzinfo=dt.UTC)
        if done(r) and now - ko >= SETTLED_AFTER:
            out.append({"id": str(game_id), "season": season, "kickoff": kickoff})
    return out


def in_window(window: list[tuple[int, int]], hour: int) -> bool:
    return not window or any(a <= hour < b for a, b in window)


def wait_for_window(window: list[tuple[int, int]], stop: threading.Event) -> None:
    while not stop.is_set() and not in_window(window, dt.datetime.now(dt.UTC).hour):
        log("outside the quiet window, waiting")
        stop.wait(300)


def packs(base: str, auth: str, body: dict) -> dict:
    """One /admin/api/packs call, spaced MIN_GAP_S apart across lanes; a 429 waits out its Retry-After."""
    while True:
        if STOP.is_set():
            raise Stop
        with _lock:
            gap = _last_start[0] + MIN_GAP_S - time.monotonic()
            if gap > 0:
                time.sleep(gap)
            _last_start[0] = time.monotonic()
        try:
            return get_json(
                f"{base}/admin/api/packs",
                {"Authorization": f"Basic {auth}"},
                body,
                timeout=300,
            )
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                # a wrong password counts against this IP's sign-in lockout on every retry: stop at the first one
                STOP.set()
                log(f"{e.code} from the admin API: check ADMIN_USER and ADMIN_PASS; stopping")
                raise Stop from e
            if e.code == 429:
                wait = int(e.headers.get("Retry-After") or 60)
                # a long wait is the sign-in lockout (failed logins from this IP), not the request rate
                log(f"429 from the admin API, waiting {wait}s" + (" (sign-in lockout?)" if wait > 120 else ""))
                STOP.wait(wait)
                continue
            raise


def write_manifests(out: Path, league: str, seasons: list[int], games: list[dict], state: dict, processor) -> None:
    """manifest-<league>-<season>.json: what this run decided was final, and what each game's copy is now."""
    for s in seasons:
        rows = [
            {**g, **{k: state.get(g["id"], {}).get(k) for k in ("state", "processor", "gzipBytes", "status", "error")}}
            for g in games
            if g["season"] == s
        ]
        if rows:
            (out / f"manifest-{league}-{s}.json").write_text(
                json.dumps(
                    {
                        "league": league,
                        "season": s,
                        "generated": f"{dt.datetime.now(dt.UTC):%Y-%m-%dT%H:%M:%SZ}",
                        "rule": "completed and kicked off >= 2 days ago (NFL: from the day after gameday)",
                        "processor": processor,
                        "games": rows,
                    },
                    indent=1,
                )
            )


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--base", default="https://gameonpaper.com")
    ap.add_argument("--leagues", default="cfb,nfl")
    ap.add_argument(
        "--seasons",
        default="2026-2004",
        help="newest-oldest, e.g. 2026-2004, or a comma list",
    )
    ap.add_argument(
        "--window",
        default="",
        help="UTC hour ranges to run in, e.g. 07-10,13-16 (empty: any hour)",
    )
    ap.add_argument(
        "--lanes", type=int, default=2, help="processor workers held at once"
    )
    ap.add_argument(
        "--batch",
        type=int,
        default=4,
        help="ids per build request (the endpoint takes 8)",
    )
    ap.add_argument("--out", default="packs-out", help="manifests and state")
    ap.add_argument(
        "--max-builds",
        type=int,
        default=0,
        help="stop after this many processed (0: no cap)",
    )
    ap.add_argument(
        "--stale", action="store_true", help="also rebuild stale copies (pass 2)"
    )
    ap.add_argument("--dry-run", action="store_true", help="report coverage only")
    args = ap.parse_args()

    user, pw, key = (
        os.environ.get("ADMIN_USER"),
        os.environ.get("ADMIN_PASS"),
        os.environ.get("SDV_API_KEY"),
    )
    if not (user and pw and key):
        sys.exit("set ADMIN_USER, ADMIN_PASS and SDV_API_KEY")
    auth = base64.b64encode(f"{user}:{pw}".encode()).decode()
    if "-" in args.seasons:
        hi, lo = (int(x) for x in args.seasons.split("-"))
        seasons = list(range(hi, lo - 1, -1))
    else:
        seasons = [int(x) for x in args.seasons.split(",")]
    window = [tuple(int(h) for h in w.split("-")) for w in args.window.split(",") if w]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now(dt.UTC)
    exit_code = 0
    counts_lock = threading.Lock()

    for league in args.leagues.split(","):
        games: list[dict] = []
        state: dict[str, dict] = {}
        processor = None
        built = failed = 0
        try:
            games = [g for s in seasons for g in settled_finals(league, s, key, now)]
            log(f"{league}: {len(games)} settled finals over {len(seasons)} seasons")
            for i in range(0, len(games), STATUS_CHUNK):
                chunk = games[i : i + STATUS_CHUNK]
                r = packs(args.base, auth, {"league": league, "ids": [g["id"] for g in chunk], "dryRun": True})
                processor = r["processor"]
                state.update({x["id"]: x for x in r["results"]})
            count = Counter(state[g["id"]]["state"] for g in games)
            log(
                f"{league}: processor {processor}: fresh {count['fresh']}, stale {count['stale']},"
                f" missing {count['missing']}, unknown {count['failed']}"
            )

            todo = [g for g in games if state[g["id"]]["state"] == "missing"]
            if args.stale:
                todo += [g for g in games if state[g["id"]]["state"] == "stale"]
            if args.max_builds:
                todo = todo[: args.max_builds]
            if not args.dry_run and todo:
                batches = [todo[i : i + args.batch] for i in range(0, len(todo), args.batch)]

                # the pool finishes inside this iteration; the defaults only pin the names for the linter
                def run(batch: list[dict], league=league, state=state, todo=todo) -> None:
                    nonlocal built, failed
                    wait_for_window(window, STOP)
                    try:
                        r = packs(args.base, auth, {"league": league, "ids": [g["id"] for g in batch]})
                    except Stop:
                        return
                    except Exception as e:  # noqa: BLE001
                        log(f"{league}: batch {batch[0]['id']}.. failed: {e}")
                        STOP.wait(60)
                        return
                    with counts_lock:
                        for x in r["results"]:
                            state[x["id"]] = x
                            built += x["state"] == "built"
                            failed += x["state"] == "failed"
                        line = f"built {built} failed {failed} of {len(todo)}"
                    done = ",".join(f"{x['id']}:{x['state']}" for x in r["results"])
                    log(f"{league}: {batch[0]['season']} {done} | {line}")
                    if any(x.get("status") in (503, 504) for x in r["results"]):
                        # the processor is full: give the crawl its workers back for a moment
                        STOP.wait(30)

                pool = ThreadPoolExecutor(args.lanes)
                try:
                    list(pool.map(run, batches))
                except KeyboardInterrupt:
                    STOP.set()
                    raise
                finally:
                    # on Ctrl-C the queued batches are dropped; a request in flight ends on its own (R2 keeps it)
                    pool.shutdown(wait=not STOP.is_set(), cancel_futures=True)
        except KeyboardInterrupt:
            STOP.set()
            log("stopping: queued batches dropped, the manifests below hold what is known")
        except Stop:
            pass
        finally:
            write_manifests(out, league, seasons, games, state, processor)
            covered = sum(1 for g in games if state.get(g["id"], {}).get("state") in ("fresh", "built", "stale"))
            pct = 100 * covered / max(1, len(games))
            log(f"{league}: copies for {covered}/{len(games)} finals ({pct:.1f}%), built {built}, failed {failed}")
        if STOP.is_set():
            exit_code = 130
            break
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
