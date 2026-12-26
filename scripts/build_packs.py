"""R2 precompute of settled finals: fill `processed/g{CACHE_GENERATION}/{league}/{id}.json.gz` before crawlers do.
Basketball (nba, wnba, mbb, wbb) has its own copies, `processed/bball/{league}/{id}.json.gz`, made from the Data API;
only a game the Data API does not have costs the processor anything. Name those leagues in --leagues to build them.

The Worker's /admin/api/packs does the work (astro/src/pages/admin/api/packs.ts): for each id it keeps a copy this
processor wrote, else runs /process through the API and writes the payload to R2. One request runs its ids one at a
time, so `--lanes` is how many processor workers this holds. Run it in the quiet hours, newest season first:

  ADMIN_USER=... ADMIN_PASS=... SDV_API_KEY=... PYTHONUNBUFFERED=1 \
    python -I scripts/build_packs.py --leagues cfb,nfl --seasons 2026-2004 --window 07-10,13-16 >> build_packs.log 2>&1

Football seasons are named by the year they start, basketball's by the year they end (2026 is 2025-26; the WNBA's is its
calendar year), so give the two sports a run each. Without --seasons a run covers the league's current one back to 2004.

Pass 1 builds the missing copies (each one a crawler would otherwise compute on the page's clock), every season newest
first; pass 2 rebuilds the stale ones (another processor wrote them; pages keep serving them meanwhile). The manifest
(`--out`/manifest-<league>-<season>.json) is what this run decided was final, and what each game's copy is now: a
settled final is `completed` and kicked off two days ago or more, as the page's isSettledFinal. `--dry-run` only
reports coverage (the per-league launch gate). R2 is the state: a stopped run started again asks what each copy is and
goes on from there. It lives outside python/ on purpose: the processor version hashes that folder's modules, so an
edit here would mark every copy stale. The run stops (exit 3) if the processor or CACHE_GENERATION changes under it (a deploy):
start it again to re-read what each copy is.
Exit codes: 0 done, 4 some games failed, 2 login refused, 3 deploy, 130 Ctrl-C; 1 is a crash or missing credentials.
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
import re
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
        {"select": "espn,gameday,gametime,away_score", "limit": "1000"},
        lambda r: r["espn"],
        # gameday + gametime are US Eastern; +5 h (EST) is never earlier than the real UTC kickoff, so a game is not
        # called settled before the page's isSettledFinal would (in EDT it is an hour later: conservative)
        lambda r: nfl_kickoff(r),
        lambda r: r["away_score"] is not None,
    ),
}
BASKETBALL = ("nba", "wnba", "mbb", "wbb")
for _lg in BASKETBALL:
    SCHEDULE[_lg] = (
        {
            "select": "id,date,status_type_completed" + (",play_by_play_available" if _lg in ("mbb", "wbb") else ""),
            "limit": "10000",
        },
        lambda r: r["id"],
        lambda r: r["date"],
        # some seasons were loaded with the flag as text. College games ESPN has no plays for are left out: there is nothing
        # to keep. The NBA's and WNBA's own flag says no for games that do have plays, so it is not read for them
        lambda r, college=_lg in ("mbb", "wbb"): str(r["status_type_completed"]).lower() == "true"
        and not (college and str(r.get("play_by_play_available")).lower() == "false"),
    )
GAME_ID = re.compile(r"^\d{6,12}$")  # the endpoint's own id rule: one bad id refuses the whole request
STATUS_CHUNK = 200  # ids per dry-run request (R2 heads only)
# Settled finals with no play-by-play to build from: every build answered "Game ID N has no PBP" (the processor got
# zero plays, python.ts parsePlays) or "No data available for this game." (all 860 failures in the manifests of run
# 48554545451, 2026-12-10; 2004-2025, most of them 2004-2007 CFB). They are not tried again and not counted as missing;
# one that gains a copy still counts as covered. Delete an id (or the list) to try again after a processor change.
NO_PBP = {
    "cfb": frozenset(
        """
        242410193 242462199 242462711 242480021 242480062 242480068 242480195 242480242 242480252 242480276
        242480309 242482751 242502348 242550058 242550189 242550235 242550249 242550328 242550349 242552005
        242552006 242552132 242552309 242552348 242552426 242552440 242552459 242552628 242552638 242552655
        242620023 242620166 242620193 242620202 242620242 242620248 242622117 242622199 242622393 242622439
        242622440 242672309 242682459 242690005 242690021 242690036 242690050 242690151 242690166 242690195
        242690202 242690309 242692050 242692199 242692433 242692439 242692567 242692628 242692655 242730276
        242742005 242760023 242760036 242760050 242760058 242760062 242760235 242760249 242760349 242762084
        242762117 242762132 242762199 242762229 242762439 242762459 242762638 242762649 242762653 242762751
        242812572 242820252 242830050 242830062 242830070 242830151 242830166 242830193 242830195 242830242
        242830278 242830326 242830328 242830349 242832005 242832006 242832050 242832116 242832117 242832393
        242832711 242832751 242890005 242900021 242900058 242900070 242900189 242900235 242900252 242902032
        242902084 242902116 242902309 242902426 242902433 242902439 242902440 242902458 242902459 242902567
        242902638 242902649 242902711 242960036 242970050 242970062 242970167 242970193 242970195 242970249
        242970276 242970309 242972005 242972006 242972132 242972226 242972348 242972393 242972426 242972440
        242972572 242972628 242972649 242972655 242972711 243040023 243040036 243040050 243040151 243040166
        243040189 243040202 243040248 243040249 243040276 243040278 243042050 243042117 243042132 243042309
        243042393 243042426 243042653 243042751 243070193 243080005 243100309 243102006 243110062 243110070
        243110166 243110189 243110242 243110248 243110252 243110349 243112084 243112116 243112199 243112433
        243112439 243112440 243112567 243112653 243112655 243142459 243162032 243170235 243170278 243180005
        243180036 243180038 243180058 243180084 243180096 243180150 243180189 243180195 243180218 243180249
        243180252 243180309 243182005 243182050 243182084 243182226 243182309 243182348 243182393 243182567
        243182655 243182711 243232032 243250021 243250062 243250151 243250167 243250202 243250276 243250278
        243250328 243250349 243252005 243252006 243252065 243252117 243252132 243252199 243252226 243252433
        243252628 243252653 243282116 243282649 243320023 243320058 243322226 243322229 243322572 243322628
        243340242 243370193 243392426 243660057 243660097 243660135 243662509 250010130 250010221 250010245
        250010275 250010277 250012294 250030259 250040030 252442433 252460008 252460023 252460066 252460204
        252460258 252462032 252462306 252462567 252462653 252530008 252530012 252530084 252530096 252530193
        252530239 252532032 252532309 252532393 252532653 252600002 252600024 252600025 252600152 252600154
        252600264 252600265 252600309 252602005 252602483 252652226 252670070 252670238 252672032 252672306
        252672567 252740023 252740050 252740062 252740070 252740189 252740204 252742348 252742433 252770249
        252790309 252810008 252810068 252810166 252810328 252812348 252812440 252862032 252880062 252880068
        252880278 252882226 252882229 252882433 252882440 252882459 252932653 252950023 252950154 252950328
        252952032 252952306 252952348 252952393 253010127 253020030 253020052 253020068 253020096 253020166
        253020204 253020252 253020309 253022306 253022348 253022459 253090052 253090068 253090249 253090328
        253092309 253092393 253092433 253092440 253092653 253160062 253160070 253160166 253160238 253160265
        253160309 253160349 253162032 253162226 253162309 253162393 253230008 253230023 253230068 253230152
        253230248 253230249 253230328 253230349 253232229 253232306 253232426 253232439 253232638 253300023
        253300166 253300249 253302226 253302348 253302433 253302653 253372229 262430068 262430166 262432393
        262432433 262440278 262450036 262450084 262450152 262450264 262452032 262452306 262452509 262452653
        262520008 262520059 262520096 262520239 262520252 262520258 262520276 262522306 262572393 262590059
        262590070 262590166 262590258 262590264 262590265 262590328 262590333 262592348 262660023 262660024
        262660145 262660238 262660239 262660252 262660309 262730096 262730204 262730238 262730239 262730249
        262730328 262732229 262732433 262800070 262800249 262800328 262802032 262850228 262852226 262870023
        262870024 262870265 262870278 262872348 262872653 262912226 262940166 262942032 262942348 262942433
        262942440 263010023 263010309 263012226 263012306 263012440 263012653 263080070 263080166 263080204
        263080249 263080265 263080328 263082393 263082653 263150062 263150096 263150264 263150278 263150309
        263152032 263152226 263152229 263152440 263220062 263220096 263220249 263220276 263220278 263222229
        263222348 263222653 263282348 263290070 263290145 263290309 263290328 263292226 263292393 263292433
        263360023 263360166 263360309 263362229 272440009 272440058 272440084 272440150 272440153 272440195
        272440238 272440242 272440245 272442226 272442348 272442579 272510012 272510070 272510167 272510197
        272510218 272510265 272512567 272512641 272580005 272580202 272580204 272580235 272582032 272650009
        272650021 272650070 272650195 272650248 272650249 272652084 272652638 272702032 272720008 272720195
        272720197 272720202 272720248 272790150 272790218 272792084 272792309 272792638 272860005 272860024
        272860036 272860193 272862032 272862084 272862348 272930005 272930197 272930218 272930242 273002084
        273002638 273070005 273070070 273070145 273070150 273070193 273070242 273072032 273072633 273072655
        273140005 273140167 273140202 273140276 273142459 273142567 273210036 273210218 273210242 273210248
        273210333 273212084 273212348 273212567 273212638 273280021 273280023 273280070 273280167 273280242
        273280248 273280276 273282229 273282459 273352653 282430005 282430012 282430084 282430248 282432440
        282500012 282500036 282500070 282500183 282502032 282570070 282570248 282572032 282642655 282710218
        282712649 282780166 282782649 282782711 282850021 282990070 282990249 282992649 283060258 283062638
        283132393 283250059 283262649 283270218 283330218 283412229 292460218 292480127 292480193 292480238
        292550249 292620024 292622348 292760021 292762084 292830218 292830235 292830265 292832084 292900195
        292970193 293042638 293180235 293250023 293312006 293392348 302452309 302470103 302472199 302540077
        302540142 302610235 302612638 302680077 302680183 302820195 302820249 302890098 302890249 302960070
        302962032 303030062 303032226 303100249 303172116 303310278 303312229 303312653 312462633 312532006
        312600235 312602439 312670235 312672653 312950333 313160077 313160202 313160235 313230077 313302348
        322430328 322450006 322450154 322450167 322450309 322520036 322592572 322592638 322662655 322730113
        322732459 322732655 322870195 322870326 322872655 323152006 323220113 400361387 400547665 400547715
        400547809 400547919 400548012 400548062 400548068 400548070 400548080 400548081 400548095 400548125
        400548223 400548227 400548269 400548403 400548409 400548416 400763646 400763654 400787107 400787345
        400787357 400787363 400787481 400868914 400868922 400869156 400869182 400869229 400869241 400869274
        400869306 400869353 400869370 400869383 400869384 400869390 400869420 400869569 400869819 400869828
        400869842 400935239 400941794 400944828 400944860 400944873 401015050 401019521 401021675 401121942
        401207162 401212477 401234567 401237123 401249889 401281943 401282051 401282054 401282101 401282173
        401282177 401282185 401282186 401282202 401282236 401282255 401282264 401282265 401282608 401282610
        401282611 401282612 401282642 401287891 401287901 401287906 401287940 401300994 401301000 401301011
        401302348 401308835 401308843 401309541 401309566 401309574 401309592 401309600 401309607 401309615
        401309619 401309630 401309643 401309842 401309858 401310693 401310694 401310695 401310696 401310698
        401310699 401310745 401310861 401328545 401403887 401403965 401403977 401403984 401403986 401404094
        401404154 401405084 401405147 401409241 401411112 401413256 401414778 401415015 401415029 401415212
        401415222 401415228 401415250 401415610 401415623 401415624 401415626 401415646 401416599 401416606
        401416618 401416619 401416626 401416637 401416648 401426342 401426362 401426545 401426549 401426562
        401426585 401426595 401426597 401520169 401520241 401524010 401525462 401525551 401532401 401532576
        401532629 401628396 401628492 401628504 401628508 401628511 401635537 401635541 401636387 401636867
        401641034 401643730 401643737 401643783 401643813 401644689 401644730 401644780 401645335 401754622
        401778314
        """.split()
    ),
    "nfl": frozenset(
        """
        241010006 241010011 241010017 241010018 241010023 241010034 250919018 270906011 400554366
        """.split()
    ),
}
MIN_GAP_S = 7.0  # between request starts, all lanes together: under the admin API's 10 basic-auth calls a minute

_lock = threading.Lock()
_last_start = [0.0]
STOP = threading.Event()  # Ctrl-C, a refused login or a deploy: every wait below ends early on it
STOP_EXIT = [130]  # the exit code for why STOP was set (130 Ctrl-C, 2 login refused, 3 deploy)


class Stop(Exception):
    """Raised by packs() once STOP is set, so a lane ends instead of sending another request."""


def nfl_kickoff(r: dict) -> str | None:
    if not r.get("gameday"):
        return None
    t = dt.datetime.fromisoformat(f"{r['gameday']}T{r.get('gametime') or '23:59'}") + dt.timedelta(hours=5)
    return f"{t:%Y-%m-%dT%H:%M}:00Z"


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
    for attempt in range(3):
        try:
            rows = get_json(f"{DATA_API}/v1/{league}/schedule?{q}", {"Authorization": f"Bearer {key}"}).get("data", [])
            break
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                # the Data API refused the key: every season would fail the same way, so stop the run here
                STOP_EXIT[0] = 2
                STOP.set()
                log(f"{e.code} from the Data API: check SDV_API_KEY; stopping")
                raise Stop from e
            if e.code < 500 or attempt == 2:
                raise
            log(f"{league} {season}: schedule fetch failed ({e}), retrying")
            STOP.wait(30 * (attempt + 1))
        except (urllib.error.URLError, TimeoutError) as e:
            if attempt == 2:
                raise
            log(f"{league} {season}: schedule fetch failed ({e}), retrying")
            STOP.wait(30 * (attempt + 1))
    out: list[dict] = []
    seen: set[str] = set()  # a schedule can hold a game twice
    for r in rows:
        game_id, kickoff = gid(r), start(r)
        if not game_id or not kickoff:
            continue
        ko = dt.datetime.fromisoformat(kickoff.replace("Z", "+00:00"))
        if ko.tzinfo is None:
            ko = ko.replace(tzinfo=dt.UTC)
        if not GAME_ID.match(str(game_id)):
            log(f"{league} {season}: skipping id {game_id!r} (not a game id)")
        elif done(r) and now - ko >= SETTLED_AFTER and str(game_id) not in seen:
            seen.add(str(game_id))
            out.append({"id": str(game_id), "season": season, "kickoff": kickoff})
    return out


def current_season(league: str, now: dt.datetime) -> int:
    """The season the league is in: football's is the year it starts, basketball's the year it ends."""
    if league in ("cfb", "nfl"):
        return now.year - (now.month < 8)
    return now.year if league == "wnba" else now.year + (now.month >= 10)


def in_window(window: list[tuple[int, int]], hour: int) -> bool:
    # a range that wraps midnight (22-02) is the hours from a to b through 00
    return not window or any((a <= hour < b) if a <= b else (hour >= a or hour < b) for a, b in window)


def wait_for_window(window: list[tuple[int, int]], stop: threading.Event) -> None:
    while not stop.is_set() and not in_window(window, dt.datetime.now(dt.UTC).hour):
        log("outside the quiet window, waiting")
        stop.wait(300)


def packs(base: str, auth: str, body: dict) -> dict:
    """One /admin/api/packs call, spaced MIN_GAP_S apart across lanes; a 429 waits out its Retry-After, a 5xx or a
    network error is tried 4 times."""
    tries = limited = 0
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
                STOP_EXIT[0] = 2
                STOP.set()
                log(f"{e.code} from the admin API: check ADMIN_USER and ADMIN_PASS (a 403 can be a challenge); stopping")
                raise Stop from e
            if e.code == 429:
                ra = e.headers.get("Retry-After") or ""
                wait = int(ra) if ra.isdigit() else 60
                # a long wait is the sign-in lockout (failed logins from this IP), not the request rate
                log(f"429 from the admin API, waiting {wait}s" + (" (sign-in lockout?)" if wait > 120 else ""))
                limited += 1
                if limited > 5:
                    raise  # still limited after six waits: this league stops rather than idling to the timeout
                STOP.wait(wait)
                continue
            if e.code < 500:
                raise
            err: Exception = e
        except (urllib.error.URLError, TimeoutError) as e:
            err = e
        tries += 1
        if tries >= 4:
            raise err
        log(f"admin API: {err}; retry {tries} of 3")
        STOP.wait(30 * tries)


def write_manifests(
    out: Path, league: str, seasons: list[int], games: list[dict], state: dict, processor, generation
) -> None:
    """manifest-<league>-<season>.json: what this run decided was final, and what each game's copy is now."""
    for s in seasons:
        rows = [
            {**g, **{k: state.get(g["id"], {}).get(k) for k in ("state", "processor", "gzipBytes", "status", "error")}}
            for g in games
            if g["season"] == s
        ]
        if rows:
            # a Ctrl-C mid-write must not leave half a file: write aside, then swap it in
            tmp = out / f"manifest-{league}-{s}.json.tmp"
            tmp.write_text(
                json.dumps(
                    {
                        "league": league,
                        "season": s,
                        "generated": f"{dt.datetime.now(dt.UTC):%Y-%m-%dT%H:%M:%SZ}",
                        "rule": "completed and kicked off >= 2 days ago (NFL kickoff: gameday + gametime ET, as EST)",
                        "processor": processor,
                        "generation": generation,
                        "games": rows,
                    },
                    indent=1,
                )
            )
            os.replace(tmp, out / f"manifest-{league}-{s}.json")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--base", default="https://gameonpaper.com")
    ap.add_argument("--leagues", default="cfb,nfl")
    ap.add_argument(
        "--seasons",
        default="",
        help="newest-oldest, e.g. 2026-2004, or a comma list (empty: each league's current season back to 2004)",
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
        default=0,
        help="ids per build request (the endpoint takes 8; default 4, and 8 for basketball, whose builds are reads)",
    )
    ap.add_argument("--out", default="packs-out", help="manifests and state")
    ap.add_argument(
        "--max-builds",
        type=int,
        default=0,
        help="build at most this many games per league (0: no cap)",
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
    named: list[int] = []
    if "-" in args.seasons:
        lo, hi = sorted(int(x) for x in args.seasons.split("-"))  # 2004-2026 means the same as 2026-2004
        named = list(range(hi, lo - 1, -1))
    elif args.seasons:
        named = [int(x) for x in args.seasons.split(",")]
    window = [tuple(int(h) for h in w.split("-")) for w in args.window.split(",") if w]
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    now = dt.datetime.now(dt.UTC)
    exit_code = 0
    errors = 0  # failed games and skipped seasons, all leagues: any makes the exit code 4
    counts_lock = threading.Lock()

    for league in args.leagues.split(","):
        seasons = named or list(range(current_season(league, now), 2003, -1))
        batch_size = args.batch or (8 if league in BASKETBALL else 4)
        games: list[dict] = []
        state: dict[str, dict] = {}
        processor = generation = None
        built = failed = 0
        listed = NO_PBP.get(league, frozenset())
        no_pbp: set[str] = set()
        try:
            for s in seasons:
                try:
                    games += settled_finals(league, s, key, now)
                except (urllib.error.URLError, TimeoutError) as e:
                    # one season the Data API cannot list is skipped, not the run: the manifest says so by its absence
                    log(f"{league} {s}: schedule unavailable, season skipped: {e}")
                    errors += 1
            log(f"{league}: {len(games)} settled finals over {len(seasons)} seasons")
            for i in range(0, len(games), STATUS_CHUNK):
                chunk = games[i : i + STATUS_CHUNK]
                r = packs(args.base, auth, {"league": league, "ids": [g["id"] for g in chunk], "dryRun": True})
                if processor is not None and (r["processor"], r.get("generation")) != (processor, generation):
                    # a deploy between chunks: the earlier states were read against another processor
                    log(f"{league}: processor/generation changed during the coverage read; stopping: start again")
                    STOP_EXIT[0] = 3
                    STOP.set()
                    raise Stop
                processor, generation = r["processor"], r.get("generation")
                state.update({x["id"]: x for x in r["results"]})
            count = Counter(state[g["id"]]["state"] for g in games)
            no_pbp = {g["id"] for g in games if state[g["id"]]["state"] == "missing" and g["id"] in listed}
            log(
                f"{league}: processor {processor}: fresh {count['fresh']}, stale {count['stale']},"
                f" missing {count['missing'] - len(no_pbp)}, no pbp {len(no_pbp)}, unknown {count['failed']}"
            )
            errors += count["failed"]  # a copy whose state could not be read is not coverage

            todo = [g for g in games if state[g["id"]]["state"] == "missing" and g["id"] not in listed]
            if args.stale:
                # a listed final with a copy keeps it: rebuilding would only fail again
                todo += [g for g in games if state[g["id"]]["state"] == "stale" and g["id"] not in listed]
            if args.max_builds:
                todo = todo[: args.max_builds]
            if not args.dry_run and todo:
                batches = [todo[i : i + batch_size] for i in range(0, len(todo), batch_size)]

                # a request that used up its retries (429s, 5xx, network) stops this league: its queued batches
                # would only spend their own retries on the same trouble. The next league still runs.
                league_stop = threading.Event()

                # the pool finishes inside this iteration; the defaults only pin the names for the linter
                def run(
                    batch: list[dict],
                    league=league,
                    state=state,
                    todo=todo,
                    was=(processor, generation),
                    league_stop=league_stop,
                ) -> None:
                    nonlocal built, failed
                    wait_for_window(window, STOP)
                    if league_stop.is_set():
                        return
                    try:
                        r = packs(args.base, auth, {"league": league, "ids": [g["id"] for g in batch]})
                    except Stop:
                        return
                    except Exception as e:  # noqa: BLE001
                        log(f"{league}: batch {batch[0]['id']}.. failed: {e}; this league stops")
                        league_stop.set()
                        with counts_lock:
                            for g in batch:
                                state[g["id"]] = {"state": "failed", "error": f"request: {e}"[:200]}
                            failed += len(batch)
                        return
                    now_is = (r["processor"], r.get("generation"))
                    if now_is != was:
                        # a deploy mid-run: what is fresh, stale or missing was decided against the old processor
                        log(f"{league}: processor/generation {was} is now {now_is}; stopping: start again to re-read")
                        STOP_EXIT[0] = 3
                        STOP.set()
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
                    # on a stop the queued batches are dropped and a request in flight is waited for, so the manifest
                    # records what it built: a batch is usually under a minute, and its 300 s request timeout is inside
                    # the workflow's 6-minute kill grace
                    pool.shutdown(wait=True, cancel_futures=True)
        except (urllib.error.URLError, TimeoutError) as e:
            # the admin API failed past its retries: this league stops, the next one is tried
            log(f"{league}: admin API unavailable, league stopped: {e}")
            errors += 1
        except KeyboardInterrupt:
            STOP.set()
            log("stopping: queued batches dropped; a request in flight finishes before exit (R2 keeps it)")
        except Stop:
            pass
        finally:
            # the manifests say why these have no copy, a run stopped mid-read included
            no_pbp = {g["id"] for g in games if state.get(g["id"], {}).get("state") == "missing" and g["id"] in listed}
            for i in no_pbp:
                state[i] = {**state[i], "state": "no pbp"}
            write_manifests(out, league, seasons, games, state, processor, generation)
            covered = sum(1 for g in games if state.get(g["id"], {}).get("state") in ("fresh", "built", "stale"))
            wanted = len(games) - len(no_pbp)  # finals ESPN has play-by-play for
            pct = 100 * covered / max(1, wanted)
            log(
                f"{league}: copies for {covered}/{wanted} finals ({pct:.1f}%; {len(no_pbp)} without pbp skipped),"
                f" built {built}, failed {failed}"
            )
        errors += failed
        if STOP.is_set():
            exit_code = STOP_EXIT[0]
            break
    if exit_code == 0 and errors:
        log(f"{errors} failed games or skipped seasons: exit 4 (the manifests list them)")
        exit_code = 4  # not 1: Python exits 1 on a traceback, which must not read as "some failed"
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
