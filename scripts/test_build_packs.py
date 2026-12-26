"""Checks for build_packs.py: `python -I scripts/test_build_packs.py` (or pytest). No network: get_json is stubbed."""

import datetime as dt
import importlib.util
import io
import pathlib
import urllib.error

spec = importlib.util.spec_from_file_location("build_packs", pathlib.Path(__file__).with_name("build_packs.py"))
bp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bp)
bp.MIN_GAP_S = 0
bp.STOP.wait = lambda timeout=None: bp.STOP.is_set()  # no real sleeps


def http_error(code, retry_after=None):
    return urllib.error.HTTPError("u", code, "x", {"Retry-After": retry_after} if retry_after else {}, io.BytesIO(b""))


def reset():
    bp.STOP.clear()
    bp.STOP_EXIT[0] = 130


def test_nfl_kickoff_is_never_before_the_real_one():
    # Sunday night 20:20 ET on 2025-09-07 is 00:20Z on 09-08 (EDT); the rule may be late, never early
    assert bp.nfl_kickoff({"gameday": "2025-09-07", "gametime": "20:20"}) == "2025-09-08T01:20:00Z"
    assert bp.nfl_kickoff({"gameday": "2025-09-07", "gametime": None}) == "2025-09-08T04:59:00Z"
    assert bp.nfl_kickoff({"gameday": None}) is None


def test_window_wraps_midnight():
    w = [(22, 2), (13, 16)]
    assert [h for h in range(24) if bp.in_window(w, h)] == [0, 1, 13, 14, 15, 22, 23]
    assert bp.in_window([], 5)


def test_settled_finals_rule():
    now = dt.datetime(2025, 9, 10, 1, 0, tzinfo=dt.UTC)
    rows = [
        {"espn": "401000001", "gameday": "2025-09-07", "gametime": "13:00", "away_score": 20},  # settled
        {"espn": "401000002", "gameday": "2025-09-07", "gametime": "20:20", "away_score": 20},  # 47h40m: not yet
        {"espn": "401000003", "gameday": "2025-09-04", "gametime": "20:20", "away_score": None},  # not played
        {"espn": "401000004.0", "gameday": "2025-09-04", "gametime": "20:20", "away_score": 3},  # not a game id
    ]
    bp.get_json = lambda *a, **k: {"data": rows}
    assert [g["id"] for g in bp.settled_finals("nfl", 2025, "k", now)] == ["401000001"]
    cfb = [{"game_id": 401752942, "start_date": "2025-09-06T16:00:00", "completed": True}]
    bp.get_json = lambda *a, **k: {"data": cfb}
    assert [g["id"] for g in bp.settled_finals("cfb", 2025, "k", now)] == ["401752942"]  # naive time read as UTC


def test_basketball_finals():
    now = dt.datetime(2026, 1, 10, tzinfo=dt.UTC)
    urls = []
    old = "2025-12-01T00:00Z"
    rows = [
        {"id": 401766458, "date": old, "status_type_completed": True, "play_by_play_available": True},
        {"id": 401766458, "date": old, "status_type_completed": True, "play_by_play_available": True},  # listed twice
        {"id": "401766459", "date": old, "status_type_completed": "true", "play_by_play_available": None},  # text flag
        {"id": 401766460, "date": old, "status_type_completed": False, "play_by_play_available": True},  # postponed
        {"id": 401766461, "date": old, "status_type_completed": True, "play_by_play_available": False},  # no plays
        {"id": 401766462, "date": "2026-01-09T00:00Z", "status_type_completed": True},  # yesterday's
    ]
    bp.get_json = lambda url, *a, **k: urls.append(url) or {"data": rows}
    assert [g["id"] for g in bp.settled_finals("mbb", 2026, "k", now)] == ["401766458", "401766459"]
    assert "/v1/mbb/schedule?" in urls[0] and "play_by_play_available" in urls[0] and "season=2026" in urls[0]
    # the NBA's flag is wrong for games that do have plays: it is neither asked for nor a reason to skip one
    assert [g["id"] for g in bp.settled_finals("nba", 2026, "k", now)] == ["401766458", "401766459", "401766461"]
    assert "play_by_play_available" not in urls[1]


def test_current_season():
    def on(league, *day):
        return bp.current_season(league, dt.datetime(*day, tzinfo=dt.UTC))

    assert [on("cfb", 2026, 7, 31), on("cfb", 2026, 8, 1), on("nfl", 2027, 1, 5)] == [2025, 2026, 2026]
    assert [on("nba", 2026, 9, 30), on("nba", 2026, 10, 1), on("mbb", 2027, 1, 5)] == [2026, 2027, 2027]
    assert [on("wnba", 2026, 5, 1), on("wnba", 2026, 12, 1)] == [2026, 2026]


def test_no_seasons_named_is_each_leagues_own_run():
    seen, sizes = {}, {}

    def finals(league, season):
        seen.setdefault(league, []).append(season)
        return [{"id": f"40{season}{i:02}", "season": season, "kickoff": "2020-01-01T00:00Z"} for i in range(8)][
            : 8 if season == 2010 else 0
        ]

    def answer(url, body):
        if body.get("dryRun"):
            return status(body)
        sizes.setdefault(body["league"], []).append(len(body["ids"]))
        return status(body, "built")

    assert run_main(["--leagues", "nfl,nba"], answer, finals) == 0
    now = dt.datetime.now(dt.UTC)
    for lg in ("nfl", "nba"):
        assert seen[lg] == list(range(bp.current_season(lg, now), 2003, -1)), lg
    # a basketball build is a few reads, so its requests carry the endpoint's full 8 games
    assert sizes == {"nfl": [4, 4], "nba": [8]}


def test_refused_login_stops_after_one_call():
    reset()
    calls = []

    def refuse(*a, **k):
        calls.append(1)
        raise http_error(401)

    bp.get_json = refuse
    try:
        bp.packs("b", "a", {})
        raise AssertionError("expected Stop")
    except bp.Stop:
        pass
    assert len(calls) == 1 and bp.STOP.is_set() and bp.STOP_EXIT[0] == 2
    try:
        bp.packs("b", "a", {})  # every later call ends at once
        raise AssertionError("expected Stop")
    except bp.Stop:
        pass
    assert len(calls) == 1


def test_5xx_and_429_are_retried_4xx_is_not():
    reset()
    date = "Wed, 21 Oct 2026 07:28:00 GMT"  # an HTTP-date Retry-After: waits the default, no crash
    answers = [http_error(502), http_error(429, date), urllib.error.URLError("reset"), {"ok": 1}]

    def flaky(*a, **k):
        x = answers.pop(0)
        if isinstance(x, Exception):
            raise x
        return x

    bp.get_json = flaky
    assert bp.packs("b", "a", {}) == {"ok": 1} and not answers
    bp.get_json = lambda *a, **k: (_ for _ in ()).throw(http_error(400))
    try:
        bp.packs("b", "a", {})
        raise AssertionError("expected HTTPError")
    except urllib.error.HTTPError as e:
        assert e.code == 400
    bp.get_json = lambda *a, **k: (_ for _ in ()).throw(http_error(503))
    try:
        bp.packs("b", "a", {})  # gives up after 4 tries
        raise AssertionError("expected HTTPError")
    except urllib.error.HTTPError as e:
        assert e.code == 503


last_out = [None]  # the --out dir of the latest run_main


def run_main(argv, get_json, finals=None):
    """main() with the network stubbed: get_json(url, headers, body) answers; finals(league, season) lists games."""
    import os
    import sys
    import tempfile

    reset()
    os.environ.update(ADMIN_USER="u", ADMIN_PASS="p", SDV_API_KEY="k")
    bp.get_json = lambda url, headers, body=None, timeout=60: get_json(url, body)
    real = bp.settled_finals
    if finals:
        bp.settled_finals = lambda league, season, key, now: finals(league, season)
    last_out[0] = tempfile.mkdtemp()
    sys.argv = ["build_packs.py", "--out", last_out[0], *argv]
    try:
        return bp.main()
    finally:
        bp.settled_finals = real


def status(body, state="missing"):
    return {"processor": "p1", "generation": "3", "results": [{"id": i, "state": state} for i in body["ids"]]}


def test_exit_codes():
    def refuse_schedule(url, body):
        raise http_error(401)

    # the Data API refusing the key stops the run as a refused login, not as skipped seasons
    assert run_main(["--leagues", "cfb", "--seasons", "2026,2025"], refuse_schedule) == 2

    seen = []

    def one_game(league, season):
        seen.append(season)
        return [{"id": f"40{season}01", "season": season, "kickoff": "2020-01-01T00:00Z"}]

    def build_fails(url, body):
        if body.get("dryRun"):
            return status(body)
        return {"processor": "p1", "generation": "3", "results": [{"id": i, "state": "failed"} for i in body["ids"]]}

    # a game that failed to build is exit 4 (a warning), never 1 (a traceback)
    assert run_main(["--leagues", "cfb", "--seasons", "2024-2026"], build_fails, one_game) == 4
    assert seen == [2026, 2025, 2024]  # an ascending range still runs newest first
    # a copy whose state could not be read is not coverage, even in a dry run
    assert run_main(["--leagues", "cfb", "--seasons", "2026", "--dry-run"], lambda u, b: status(b, "failed"), one_game) == 4
    assert run_main(["--leagues", "cfb", "--seasons", "2026", "--dry-run"], lambda u, b: status(b, "fresh"), one_game) == 0

    calls = []

    def throttled(url, body):
        if body.get("dryRun"):
            return status(body)
        calls.append(1)
        raise http_error(429, "5")

    def three_games(league, season):
        return [{"id": f"40{season}0{n}", "season": season, "kickoff": "2020-01-01T00:00Z"} for n in range(3)]

    # a 429 that outlasts its six waits stops the league: the next batches do not each spend their own budget
    argv = ["--leagues", "cfb", "--seasons", "2026", "--lanes", "1", "--batch", "1"]
    assert run_main(argv, throttled, three_games) == 4
    assert len(calls) == 6


def test_finals_without_pbp_are_skipped_not_failed():
    no_pbp = sorted(bp.NO_PBP["cfb"])[0]
    built = []

    def two_games(league, season):
        return [{"id": g, "season": season, "kickoff": "2004-09-01T00:00Z"} for g in (no_pbp, "401999901")]

    def build(url, body):
        if body.get("dryRun"):
            return status(body)
        built.extend(body["ids"])
        return {"processor": "p1", "generation": "3", "results": [{"id": i, "state": "built"} for i in body["ids"]]}

    # the no-pbp final is neither requested nor counted against coverage, so the run is clean (exit 0, not 4)
    lines, real_log = [], bp.log
    bp.log = lines.append
    try:
        assert run_main(["--leagues", "cfb", "--seasons", "2004"], build, two_games) == 0
    finally:
        bp.log = real_log
    assert any("copies for 1/1 finals (100.0%; 1 without pbp skipped)" in x for x in lines), lines
    assert built == ["401999901"]
    assert bp.json.loads((pathlib.Path(last_out[0]) / "manifest-cfb-2004.json").read_text())["games"][0]["state"] == "no pbp"
    # a listed final with a stale copy is not rebuilt under --stale
    built.clear()
    assert run_main(["--leagues", "cfb", "--seasons", "2004", "--stale"], lambda u, b: status(b, "stale") if b.get("dryRun") else build(u, b), two_games) == 0
    assert built == ["401999901"]
    # the list is per league: the same id under nfl is still built
    assert run_main(["--leagues", "nfl", "--seasons", "2004"], build, two_games) == 0
    assert no_pbp in built


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
