"""gunicorn.conf.py recycles a worker on memory: post_request ends it past its cap."""
import importlib.util
import logging
from pathlib import Path
from types import SimpleNamespace

_spec = importlib.util.spec_from_file_location("gop_gunicorn_conf", Path(__file__).parents[1] / "gunicorn.conf.py")
conf = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(conf)


def _worker(monkeypatch, rss, share=1400):
    monkeypatch.setattr(conf, "RECYCLE_RSS_MB", share)
    monkeypatch.setattr(conf, "_rss_mb", lambda: rss)
    w = SimpleNamespace(alive=True, log=logging.getLogger("t"))
    conf.post_fork(None, w)
    return w


def test_cap_is_jittered_within_the_share(monkeypatch):
    w = _worker(monkeypatch, 0)
    assert 0.85 * 1400 <= w.gop_rss_cap <= 1400


def test_over_the_cap_ends_the_worker(monkeypatch):
    w = _worker(monkeypatch, rss=1401)
    conf.post_request(w, None, None, None)
    assert w.alive is False


def test_under_the_lowest_cap_keeps_it(monkeypatch):
    w = _worker(monkeypatch, rss=0.85 * 1400 - 1)
    conf.post_request(w, None, None, None)
    assert w.alive is True


def test_no_meminfo_never_recycles_on_memory(monkeypatch):
    w = _worker(monkeypatch, rss=10_000, share=None)
    conf.post_request(w, None, None, None)
    assert w.alive is True


def test_share_never_below_a_loaded_worker():
    if conf.RECYCLE_RSS_MB:  # Linux CI; None where /proc/meminfo is missing
        assert conf.RECYCLE_RSS_MB >= conf.WORKER_RSS_MB + 300
    assert conf.max_requests >= 5000
