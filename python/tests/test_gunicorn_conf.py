"""gunicorn.conf.py recycles a worker on memory or open files: post_request ends it past its cap."""
import importlib.util
import logging
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

# Loading the config sets GOP_WORKERS for the app (app.OLD_GAME_SLOTS); keep the session's value.
_saved = os.environ.get("GOP_WORKERS")
_spec = importlib.util.spec_from_file_location("gop_gunicorn_conf", Path(__file__).parents[1] / "gunicorn.conf.py")
conf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(conf)
if _saved is None:
    os.environ.pop("GOP_WORKERS", None)
else:
    os.environ["GOP_WORKERS"] = _saved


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
    w.nr = conf.FD_SAMPLE + 1
    conf.post_request(w, None, None, None)
    assert w.alive is True  # not a sampled request
    w.nr = 2 * conf.FD_SAMPLE
    conf.post_request(w, None, None, None)
    assert w.alive is False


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


def test_a_container_limit_below_the_host_wins(monkeypatch):
    monkeypatch.setattr(conf, "_cgroup_limit_mb", lambda: 4096.0)
    total = conf._total_mem_mb()
    assert total is None or total <= 4096.0  # None where /proc/meminfo is missing
