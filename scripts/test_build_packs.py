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


if __name__ == "__main__":
    for name, f in list(globals().items()):
        if name.startswith("test_"):
            f()
            print("ok", name)
