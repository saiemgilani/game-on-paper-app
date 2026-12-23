"""'live-shared-copy' (app.live_games_capped): with X-GOP-Live, which the Worker sends only with the flag on, a host
computes at most LIVE_BUDGET of live games (a football game weighs 6), keeps a game it already holds, and answers a
new one past the budget 503 `live-cap`, not retried. Without the header nothing is counted or refused."""

import base64
import importlib
import os
import sys
import time

import pytest


@pytest.fixture
def app_mod(monkeypatch, tmp_path):
    monkeypatch.setenv("PYTHON_HTTP_TOKEN", "secret")
    monkeypatch.setenv("GOP_SLOT_DIR", str(tmp_path))
    import app as mod

    importlib.reload(mod)
    monkeypatch.setattr(
        mod,
        "_process_game",
        lambda league, game_id, source=None: ({"ran": game_id}, 200),
    )
    monkeypatch.setattr(
        mod,
        "_process_basketball",
        lambda league, game_id, source=None: ({"ran": game_id}, 200),
    )
    return mod


def _headers(live=True):
    h = {"Authorization": "Bearer " + base64.b64encode(b"secret").decode()}
    return {**h, "X-GOP-Live": "1"} if live else h


def _hold(mod, league, n, first=401000000, age=0):
    """n live games this host already computes, as other workers admitted them `age` seconds ago."""
    os.makedirs(mod._live_dir(), exist_ok=True)
    at = time.time() - age
    for k in range(n):
        path = os.path.join(mod._live_dir(), f"{league}-{first + k}")
        open(path, "a").close()
        os.utime(path, (at, at))


@pytest.mark.parametrize("league", ["cfb", "nfl"])
def test_football_past_the_budget_is_refused_and_not_retried(app_mod, league):
    _hold(app_mod, "cfb", 25)  # 25 x 6 = 150: the budget is spent
    r = app_mod.app.test_client().get(
        f"/{league}/401520150/process", headers=_headers()
    )
    assert r.status_code == 503
    assert r.get_json()["status"] == "live-cap"
    assert r.headers["X-GOP-No-Retry"] == "1" and r.headers["Retry-After"] == "60"


def test_a_held_game_keeps_its_place_when_the_budget_is_spent(app_mod):
    _hold(app_mod, "cfb", 25)
    assert app_mod.app.test_client().get(
        "/cfb/401000003/process", headers=_headers()
    ).get_json() == {"ran": 401000003}


def test_the_budget_admits_up_to_its_weight_then_refuses(app_mod):
    c = app_mod.app.test_client()
    for k in range(25):
        assert (
            c.get(f"/cfb/{401600000 + k}/process", headers=_headers()).status_code
            == 200
        )
    assert c.get("/cfb/401699999/process", headers=_headers()).status_code == 503
    # a basketball game weighs 1: none fits either
    assert c.get("/nba/401766458/process", headers=_headers()).status_code == 503


def test_basketball_weighs_one(app_mod):
    _hold(app_mod, "nba", 144)
    c = app_mod.app.test_client()
    assert (
        c.get("/cfb/401520150/process", headers=_headers()).status_code == 200
    )  # 144 + 6 = 150
    assert c.get("/mbb/401820775/process", headers=_headers()).status_code == 503  # 151
    assert (
        c.get("/nba/401000001/process", headers=_headers()).status_code == 200
    )  # already held


@pytest.mark.parametrize("path", ["/cfb/401520150/process", "/nba/401766458/process"])
def test_the_cap_runs_before_the_heavy_lock(app_mod, path):
    """A refusal is never masked by a busy 503 (which the Worker retries), and a held game stays fresh while the box is
    busy: the cap is checked outside one_heavy_at_a_time."""
    _hold(app_mod, "cfb", 25, age=app_mod.LIVE_WINDOW_S - 5)
    assert app_mod._HEAVY.acquire(blocking=False)
    try:
        c = app_mod.app.test_client()
        r = c.get(path, headers=_headers())
        assert r.get_json()["status"] == "live-cap"
        held = os.path.join(app_mod._live_dir(), "cfb-401000000")
        r = c.get("/cfb/401000000/process", headers=_headers())
        assert r.status_code == 503 and r.get_json()["status"] != "live-cap"  # busy
        assert (
            time.time() - os.path.getmtime(held) < 5
        )  # its place refreshed all the same
    finally:
        app_mod._HEAVY.release()


def test_a_quiet_game_gives_its_place_up(app_mod):
    _hold(app_mod, "cfb", 25, age=app_mod.LIVE_WINDOW_S + 5)
    assert (
        app_mod.app.test_client()
        .get("/cfb/401520150/process", headers=_headers())
        .status_code
        == 200
    )
    assert sorted(os.listdir(app_mod._live_dir())) == [".lock", "cfb-401520150"]


@pytest.mark.parametrize(
    "path",
    ["/cfb/401520150/process", "/nfl/401520150/process", "/nba/401766458/process"],
)
def test_without_the_header_nothing_is_counted_or_refused(app_mod, path):
    """The flag off: the Worker sends no X-GOP-Live, so a full budget refuses nothing and nothing is written."""
    _hold(app_mod, "cfb", 30)
    before = sorted(os.listdir(app_mod._live_dir()))
    r = app_mod.app.test_client().get(path, headers=_headers(live=False))
    assert r.status_code == 200
    assert sorted(os.listdir(app_mod._live_dir())) == before


def test_an_unusable_slot_dir_admits(app_mod, monkeypatch, tmp_path):
    blocker = tmp_path / "file"
    blocker.write_text("x")
    monkeypatch.setattr(
        app_mod, "_SLOT_DIR", str(blocker)
    )  # gop-live under a file: makedirs fails
    assert (
        app_mod.app.test_client()
        .get("/cfb/401520150/process", headers=_headers())
        .status_code
        == 200
    )


def _try_admit(mod, game_id, barrier, out):
    """One worker: every one lists the registry before any writes (a slow listdir after a common start), so without the
    flock all of them would see the last place free."""
    listdir = os.listdir

    def slow(path):
        names = listdir(path)
        time.sleep(0.2)
        return names

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(os, "listdir", slow)
        barrier.wait()
        out.put(mod._admit_live("cfb", game_id))


def test_workers_racing_for_the_last_place_admit_one(app_mod):
    """Eight workers ask for the budget's last football place at once: the flock lets exactly one in."""
    if sys.platform == "win32":
        pytest.skip("Requires POSIX fork and flock")
    pytest.importorskip("fcntl")  # the cross-worker lock is a flock; Windows has none
    import multiprocessing

    _hold(app_mod, "cfb", 24)  # 144 of 150: room for one football game
    ctx = multiprocessing.get_context("fork")
    barrier, out = ctx.Barrier(8), ctx.Queue()
    procs = [
        ctx.Process(target=_try_admit, args=(app_mod, 401700000 + k, barrier, out))
        for k in range(8)
    ]
    for p in procs:
        p.start()
    results = [out.get(timeout=30) for _ in procs]
    for p in procs:
        p.join(30)
        assert p.exitcode == 0
    assert sorted(results) == [False] * 7 + [True]
