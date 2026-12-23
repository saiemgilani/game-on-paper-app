"""gunicorn.conf.py recycles a worker on memory or open files: post_request ends it past its cap."""
import importlib.util
import logging
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

# Loading the config sets GOP_WORKERS for the app (app.OLD_GAME_SLOTS); keep the session's value.
_saved = os.environ.get("GOP_WORKERS")
_spec = importlib.util.spec_from_file_location("gop_gunicorn_conf", Path(__file__).parents[1] / "gunicorn.conf.py")
assert _spec is not None and _spec.loader is not None
conf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(conf)
if _saved is None:
    os.environ.pop("GOP_WORKERS", None)
else:
    os.environ["GOP_WORKERS"] = _saved


def test_core_count_without_affinity(monkeypatch):
    monkeypatch.delattr(os, "sched_getaffinity", raising=False)
    monkeypatch.setattr(os, "cpu_count", lambda: 3)
    assert conf._cores() == 3
    monkeypatch.setattr(os, "cpu_count", lambda: None)
    assert conf._cores() == 1


def _worker(monkeypatch, rss=0, share=1400, fds=10):
    monkeypatch.setattr(conf, "RECYCLE_RSS_MB", share)
    monkeypatch.setattr(conf, "_rss_mb", lambda: rss)
    monkeypatch.setattr(conf, "_open_fds", lambda: fds)
    w = SimpleNamespace(alive=True, nr=0, log=logging.getLogger("t"))
    conf.post_fork(None, w)
    return w


def test_caps_are_jittered_within_the_share(monkeypatch):
    caps = {_worker(monkeypatch).gop_rss_cap for _ in range(20)}
    assert len(caps) > 1
    assert all(0.85 * 1400 <= c <= 1400 for c in caps)


def test_the_share_and_its_floor():
    assert conf._recycle_share(15991, 8) == 1399  # the droplet's boot log: mem=15991MB, workers=8
    assert conf._recycle_share(1971, 2) == conf.WORKER_RSS_MB  # a 2 GB box forced up to the 2-worker minimum
    assert conf._recycle_share(4096, 4) == 716  # memory-bound: the caps stay inside the 70% budget
    assert conf._recycle_share(None, 8) is None


def test_jitter_never_goes_below_the_floor(monkeypatch):
    floor = conf.WORKER_RSS_MB
    assert all(_worker(monkeypatch, share=floor).gop_rss_cap >= floor for _ in range(20))


def test_over_the_rss_cap_ends_the_worker(monkeypatch):
    w = _worker(monkeypatch, rss=1401)
    conf.post_request(w, None, None, None)
    assert w.alive is False


def test_under_the_lowest_cap_keeps_it(monkeypatch):
    w = _worker(monkeypatch, rss=0.85 * 1400 - 1)
    conf.post_request(w, None, None, None)
    assert w.alive is True


def test_too_many_open_files_ends_the_worker_even_without_meminfo(monkeypatch):
    w = _worker(monkeypatch, rss=10_000, share=None, fds=conf.RECYCLE_FDS + 1)
    conf.post_request(w, None, None, None)
    assert w.alive is False
    w = _worker(monkeypatch, rss=10_000, share=None, fds=conf.RECYCLE_FDS)
    conf.post_request(w, None, None, None)
    assert w.alive is True  # no meminfo: never on memory, and the files are at the limit, not past it


def test_open_files_are_counted_every_fd_sample_requests(monkeypatch):
    w = _worker(monkeypatch, share=None, fds=conf.RECYCLE_FDS + 1)
    w.gop_done = 1  # the first completion was sampled and passed
    for _ in range(conf.FD_SAMPLE - 1):
        conf.post_request(w, None, None, None)
    assert w.alive is True  # completions 2..FD_SAMPLE aren't sampled
    conf.post_request(w, None, None, None)
    assert w.alive is False  # completion FD_SAMPLE + 1 is


def test_concurrent_completions_take_one_sample_each_boundary(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor

    counted = []
    w = _worker(monkeypatch, share=None)
    monkeypatch.setattr(conf, "_open_fds", lambda: counted.append(1) or 10)
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(lambda _: conf.post_request(w, None, None, None), range(10 * conf.FD_SAMPLE)))
    assert w.gop_done == 10 * conf.FD_SAMPLE
    assert len(counted) == 10


def test_request_count_backstop():
    assert (conf.max_requests, conf.max_requests_jitter) == (5000, 1000)


@pytest.mark.skipif(not sys.platform.startswith("linux"), reason="reads /proc")
def test_rss_reads_resident_memory():
    status = Path("/proc/self/status").read_text()
    vmrss_mb = int(next(line.split()[1] for line in status.splitlines() if line.startswith("VmRSS:"))) / 1024
    assert abs(conf._rss_mb() - vmrss_mb) < 8
    assert conf._open_fds() > 0


def test_an_unreadable_statm_is_logged_once(monkeypatch, caplog):
    w = _worker(monkeypatch, rss=None)
    with caplog.at_level(logging.WARNING, logger="t"):
        for _ in range(3):
            conf.post_request(w, None, None, None)
    assert w.alive is True
    assert sum("statm unreadable" in r.message for r in caplog.records) == 1


def test_the_smaller_of_host_memory_and_a_container_limit(monkeypatch):
    for host, limit, want in [(16000.0, 4096.0, 4096.0), (16000.0, 32000.0, 16000.0), (16000.0, None, 16000.0),
                              (None, 4096.0, 4096.0), (None, None, None)]:
        monkeypatch.setattr(conf, "_host_mem_mb", lambda h=host: h)
        monkeypatch.setattr(conf, "_cgroup_limit_mb", lambda m=limit: m)
        assert conf._total_mem_mb() == want, (host, limit)


def test_unset_pool_is_the_single_pool_of_today():
    assert conf._pool_sizing("", 8) == (8, 2, 1000)


def test_split_pools_share_the_hosts_budget():
    heavy, light = conf._pool_sizing("heavy", 8), conf._pool_sizing("light", 8)
    assert heavy == (6, 1, 1)  # one request per worker: a busy worker stops accepting
    assert light == (2, 8, 1000)
    assert heavy[0] + light[0] == 8


def test_an_unknown_pool_refuses_to_boot():
    with pytest.raises(ValueError):
        conf._pool_sizing("hevy", 8)


def test_a_small_host_stays_within_its_budget_and_keeps_two_heavy_workers():
    for box in range(2, 9):
        heavy, light = conf._pool_sizing("heavy", box)[0], conf._pool_sizing("light", box)[0]
        assert heavy + light == box, box
        if box >= 3:
            assert heavy >= 2, box


def test_a_split_pools_container_limit_bounds_its_recycle_caps():
    # docker-compose.do.yml (NM-0297): heavy 5632 MiB over 6 single-thread workers, light 1792 over 2 threaded ones
    assert conf._pool_recycle_share(1399, 5632.0, 6) == 938
    assert conf._pool_recycle_share(1399, 1792.0, 2, 8) == 768  # less THREADED_RESERVE_MB for requests in flight
    assert conf._pool_recycle_share(1399, 64000.0, 6) == 1399  # a roomy limit never raises the host share
    assert conf._pool_recycle_share(1399, 2000.0, 6) == conf.WORKER_RSS_MB  # never below one loaded worker
    assert conf._pool_recycle_share(1399, None, 6) == 1399
    assert conf._pool_recycle_share(None, 5632.0, 6) is None


def test_a_split_pool_sizes_the_box_from_the_host_not_its_own_limit(monkeypatch):
    # a pool's limit is its share of the box: counting it as the box would cut production's 8 workers to 5
    monkeypatch.setattr(conf, "_cores", lambda: 8)
    monkeypatch.setattr(conf, "_host_mem_mb", lambda: 15991.0)
    monkeypatch.setattr(conf, "_cgroup_limit_mb", lambda: 5888.0)
    for pool, want in [("heavy", 8), ("light", 8), ("", 5)]:
        monkeypatch.setattr(conf, "POOL", pool)
        assert conf._pick_workers()[0] == want, pool


_WIRING = """
import builtins, io, os, runpy, sys
real_open = builtins.open
fake = {"/sys/fs/cgroup/memory.max": sys.argv[2] + "\\n", "/proc/meminfo": "MemTotal:       16375628 kB\\n"}
builtins.open = lambda p, *a, **k: io.StringIO(fake[p]) if p in fake else real_open(p, *a, **k)
os.sched_getaffinity = lambda pid: set(range(int(sys.argv[3])))
g = runpy.run_path(sys.argv[1])
print(g["workers"], g["_box_workers"], g["RECYCLE_RSS_MB"])
"""


@pytest.mark.parametrize("pool, limit_bytes, cores, want", [
    ("heavy", 5632 * 1024 * 1024, 8, "6 8 938"),  # the production droplet: 8 cores, 15991 MB, docker-compose.do.yml
    ("light", 1792 * 1024 * 1024, 8, "2 8 768"),
    ("heavy", 5632 * 1024 * 1024, 16, "8 15 704"),  # more cores: no more workers than the limit holds (5632 // 700)
    ("heavy", "max", 8, "6 8 1399"),  # no limit: as before NM-0297
    ("", 4096 * 1024 * 1024, 8, "4 4 716"),  # one pool alone still sizes from its limit
])
def test_the_module_wires_a_pools_limit_into_its_workers_and_caps(pool, limit_bytes, cores, want):
    path = str(Path(__file__).parents[1] / "gunicorn.conf.py")
    out = subprocess.run([sys.executable, "-c", _WIRING, path, str(limit_bytes), str(cores)], capture_output=True, text=True,
                         env={**os.environ, "GOP_POOL": pool}, check=True).stdout.split("\n")[-2]
    assert out == want


def test_an_unlimited_v2_file_falls_through_to_a_v1_limit(monkeypatch):
    import builtins
    import io
    files = {"/sys/fs/cgroup/memory.max": "max\n", "/sys/fs/cgroup/memory/memory.limit_in_bytes": "1879048192\n"}
    real = builtins.open
    monkeypatch.setattr(builtins, "open", lambda p, *a, **k: io.StringIO(files[p]) if p in files else real(p, *a, **k))
    assert conf._cgroup_limit_mb() == 1792.0
    files["/sys/fs/cgroup/memory/memory.limit_in_bytes"] = str(1 << 62)
    assert conf._cgroup_limit_mb() is None
