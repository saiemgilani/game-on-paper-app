"""Gunicorn config for the GOP processing API.

Sizing rationale (measured 2026-08-27 over 48h of production traffic):

  * A game process is ~7.5s of CPU-bound model work and only ~0.12s of ESPN
    I/O, so this is a CPU-bound service. Worker count should track CORES, not
    the 2*cores+1 rule of thumb, which assumes I/O-bound request handling.
  * `threads` buys almost nothing here -- the GIL serialises the model work and
    only the short fetch overlaps -- so the previous workers=4 x threads=2 was
    advertising 8 slots while delivering ~4. Peak observed concurrency was 29
    against those slots, which is why p99 reached 57s: it was queueing, not
    slowness.
  * Each worker resident set is ~600MB (sportsdataverse models load per
    process), so worker count is also memory-bound. Sizing off cores alone
    would OOM a small droplet.

Both limits are computed at boot so the same file is correct on a 2-core
droplet and on whatever it is resized to next. The chosen values are logged.
"""
import os
import sys
import random
import threading

_MB = 1024 * 1024
WORKER_RSS_MB = 700          # measured ~600MB; leave headroom
MEM_FRACTION = 0.70          # never budget more than this share of RAM


def _cores():
    try:
        # respects cgroup cpu limits when present, unlike cpu_count()
        affinity = getattr(os, "sched_getaffinity", None)
        if affinity is not None:
            return max(1, len(affinity(0)))
    except (AttributeError, OSError):
        pass
    return max(1, os.cpu_count() or 1)


def _cgroup_limit_mb():
    # A container memory limit (cgroup v2, then v1), which /proc/meminfo doesn't
    # show: it reports the host's RAM. None when unlimited. Production limits each
    # pool (docker-compose.do.yml mem_limit, NM-0297).
    for path in ("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes"):
        try:
            with open(path) as f:
                raw = f.read().strip()
        except OSError:
            continue
        if raw.isdigit() and int(raw) < 1 << 60:  # v1 reports "unlimited" as a huge number
            return int(raw) / _MB
        # unlimited here ("max", or v1's huge number): the other path may still hold one
    return None


def _host_mem_mb():
    try:
        with open("/proc/meminfo") as f:
            for line in f:
                if line.startswith("MemTotal:"):
                    return float(line.split()[1]) / 1024.0
    except (OSError, ValueError):
        pass
    return None


def _total_mem_mb():
    found = [m for m in (_host_mem_mb(), _cgroup_limit_mb()) if m]
    return min(found) if found else None


def _pick_workers():
    cores = _cores()
    by_cpu = cores                      # CPU-bound: one busy worker per core
    # A split pool's container limit is that pool's share of the box, not the box: the box's budget (both pools)
    # comes from the host, and the limit bounds the pool's recycle caps instead (_pool_recycle_share). One pool
    # alone sizes from the smaller of the two, as before.
    mem = _host_mem_mb() if POOL else _total_mem_mb()
    by_mem = int((mem * MEM_FRACTION) // WORKER_RSS_MB) if mem else by_cpu
    return max(2, min(by_cpu, max(1, by_mem))), cores, mem, by_mem


POOL = os.getenv("GOP_POOL", "").strip().lower()  # heavy | light | unset (one pool): _pool_sizing below
workers, _cores_found, _mem_found, _by_mem = _pick_workers()
_box_workers = workers  # the whole host's worker budget, both pools together

bind = "0.0.0.0:5000"
# gthread, not sync: on a ~2-worker droplet, sync workers each held by an 8s
# CPU-bound /process left /healthcheck and /gop/ingest queued for a free
# worker (2026-10-29: the deploy health gate failed and cold game pages
# 524'd). A spare thread answers those light requests. A gthread worker's
# stuck thread is never reaped by `timeout`, so every ESPN call in the request
# path must stay bounded: the roster shares one budget (app._bounded_roster) and the
# Dockerfile caps sportsdataverse's timeout and retries.
worker_class = "gthread"
threads = 2                  # a spare for the light requests above
worker_connections = 1000    # gunicorn's default

# Two pools (GOP_POOL, set per container by docker-compose.do.yml; unset = the one pool above).
#   heavy: /process and every other route. One request per worker: a worker busy with a ~7 s football
#          game stops accepting, so the next request waits in the kernel queue for an idle worker. With a
#          spare thread it accepted it and answered 503 busy while other workers sat idle: cold football
#          went from ~0.66 to ~1.0 games/s on the load-test copy (ClaudeCowork
#          notes/2026-12-07-gop-load-test-results.md, fix B). nginx bounds that queue (limit_conn heavy_q on
#          its `location /`), so an overload is a quick 503 the Worker retries, not minutes of dead work.
#   light: cards, the ESPN proxy, /gop/ingest, /sources and /healthcheck (nginx's api_light upstream).
#          Sub-second, so they never wait behind a game in the heavy pool's queue. 8 threads: the proxy and
#          ingest mostly wait on I/O, and a thread costs no model memory, so ingest isn't stuck behind a card.
# On the 8-worker box heavy is 6 workers, so /process runs 6 at a time where it ran 8.
# The light pool's workers come out of the host's budget, so memory and CPU stay as one pool's.
LIGHT_WORKERS = 2  # 1 below SPLIT_FULL_AT box workers, so the two pools never exceed the box's budget
SPLIT_FULL_AT = 6
LIGHT_THREADS = 8
# A threaded pool's caps leave this much of its container limit for the requests in flight past a cap (post_request
# checks after a response): the light pool runs 16 at once.
THREADED_RESERVE_MB = 256


def _pool_sizing(pool, box_workers):
    """(workers, threads, worker_connections) for one pool on a host sized for `box_workers`.
    Heavy + light = the budget from 2 workers up. A small host's light pool is 1 worker, so heavy keeps at least 2 from
    3 up, and app.OLD_GAME_SLOTS (heavy workers - 1) always leaves current-season games a worker. A 1-2 worker host
    (heavy 1) has no such reserve: split pools are for the 8-core box."""
    light = LIGHT_WORKERS if box_workers >= SPLIT_FULL_AT else 1
    if pool == "heavy":
        return max(1, box_workers - light), 1, 1
    if pool == "light":
        return light, LIGHT_THREADS, 1000
    if pool:
        raise ValueError(f"GOP_POOL must be heavy, light or unset, not {pool!r}")
    return box_workers, 2, 1000


workers, threads, worker_connections = _pool_sizing(POOL, _box_workers)
_pool_limit = _cgroup_limit_mb() if POOL else None  # one pool alone already sized from its limit
if _pool_limit:
    # never more loaded workers than the pool's limit holds, so a host with more cores cannot overrun it
    _fits = int((_pool_limit - (THREADED_RESERVE_MB if threads > 1 else 0)) // WORKER_RSS_MB)
    workers = max(1, min(workers, _fits))
os.environ["GOP_WORKERS"] = str(workers)  # read by app.OLD_GAME_SLOTS, which leaves one worker free
timeout = 120
graceful_timeout = 30
# Recycling. The model stack leaks slowly, so a worker is replaced once it
# outgrows its share of the memory budget (post_request below), not on a short
# request count. At 400 to 480 requests each worker restarted about every 10
# min (25 recycles in the 31 min after the 2026-12-06 06:02 deploy, ClaudeCowork
# data/2026-12-06-capacity-abuse/gop-api.md), and every restart reloads ~600MB
# of models and costs a cold request. The request count stays as a backstop for
# leaks RSS doesn't show: 5000 to 6000 requests (gunicorn's jitter only adds),
# about 2 hours per worker at that deploy window's rate.
max_requests = 5000
max_requests_jitter = 1000
if POOL == "light":
    # 2 workers take nearly all the high-volume cheap requests (~140k ingest + cards a day) that 8 shared,
    # so the same ~2 hours per worker is about 4x the count
    max_requests = 20000
# Open files are the other leak: the 2026-11-16 crawl passed 1024 within ~400
# requests (EMFILE; docker-compose.do.yml nofile), so at least ~2.5 a request.
# A worker past 4096 is replaced: well above a healthy one (nginx sends
# Connection: close upstream, and gthread holds at most worker_connections=1000
# sockets), and reached long before the request backstop at that rate. Counted
# every FD_SAMPLE requests, since listing thousands of descriptors isn't free.
RECYCLE_FDS = 4096
FD_SAMPLE = 64
_RSS_FLOOR_MB = WORKER_RSS_MB  # one loaded worker (~600MB measured, WORKER_RSS_MB has the headroom)


def _recycle_share(mem_mb, n_workers):
    """Each worker's share of the MEM_FRACTION budget, never below one loaded
    worker (only a box forced up to the 2-worker minimum has a smaller share;
    there the cap would otherwise recycle after every request). None without a
    MemTotal (macOS dev)."""
    if not mem_mb:
        return None
    return max(int(mem_mb * MEM_FRACTION / n_workers), _RSS_FLOOR_MB)


def _pool_recycle_share(share_mb, limit_mb, n_workers, n_threads=1):
    """A split pool's caps inside its container limit: never above the host share, and adding up to the limit (less
    THREADED_RESERVE_MB for a threaded pool). Caps are on each worker's RSS, which counts the pages a worker shares
    with the master and its siblings once per worker while the cgroup counts them once, so caps summing to the limit
    leave that overlap (~190 MB a heavy worker, 2026-12-12) as slack for the one request a heavy worker runs past
    its cap."""
    if not share_mb or not limit_mb:
        return share_mb
    usable = limit_mb - (THREADED_RESERVE_MB if n_threads > 1 else 0)
    # ponytail: a limit under n_workers * the floor keeps the floor, and the cgroup kills workers instead
    return max(min(share_mb, int(usable / n_workers)), _RSS_FLOOR_MB)


# a share of the host's budget, whichever pool, held inside the pool's own container limit
RECYCLE_RSS_MB = _pool_recycle_share(_recycle_share(_mem_found, _box_workers), _pool_limit, workers, threads)
accesslog = "-"
loglevel = "info"


def _rss_mb():
    if sys.platform == "win32":
        return None
    try:
        with open("/proc/self/statm") as f:
            return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / _MB
    except (OSError, ValueError, IndexError, AttributeError):
        return None


def _open_fds():
    try:
        return len(os.listdir("/proc/self/fd"))
    except OSError:
        return None


def post_fork(server, worker):
    # A cgroup OOM kill (the pool past its docker-compose.do.yml limit) picks the highest score: make that a worker,
    # never the master, the container's main process, whose death restarts the pool. Raising needs no privilege.
    try:
        with open("/proc/self/oom_score_adj", "w") as f:
            f.write("500")
    except OSError:
        pass
    # Workers boot together and grow alike, so each gets its own cap (85-100%
    # of the share, never below the floor) and they don't all recycle in the
    # same minute.
    worker.gop_rss_cap = (
        max(RECYCLE_RSS_MB * random.uniform(0.85, 1.0), _RSS_FLOOR_MB)
        if RECYCLE_RSS_MB else None
    )
    # Completed requests, counted under a lock: gthread runs two at once, and
    # worker.nr counts starts, so two completions could both read past a
    # sampling boundary and skip it.
    worker.gop_done = 0
    worker.gop_done_lock = threading.Lock()


def post_request(worker, req, environ, resp):
    # Ends the worker the way max_requests does (alive = False): it finishes
    # its in-flight requests, then the arbiter starts a fresh one. Unlike
    # max_requests, this runs after the response is sent, so that response
    # doesn't carry Connection: close (nginx doesn't reuse upstream
    # connections here, so nothing depends on it).
    if not worker.alive:
        return
    cap = getattr(worker, "gop_rss_cap", None)
    rss = _rss_mb() if cap else None
    if cap and rss is None and not getattr(worker, "gop_rss_unreadable", False):
        worker.gop_rss_unreadable = True  # once per worker: the memory check is off from here
        worker.log.warning("gop recycle: /proc/self/statm unreadable, RSS check off for this worker")
    with worker.gop_done_lock:
        sampled = worker.gop_done % FD_SAMPLE == 0  # the 1st completion, then every FD_SAMPLE-th
        worker.gop_done += 1
    fds = _open_fds() if sampled else None
    if rss and rss > cap:
        worker.log.info("gop recycle: rss=%dMB > %dMB", rss, cap)
        worker.alive = False
    elif fds and fds > RECYCLE_FDS:
        worker.log.info("gop recycle: %d open files > %d", fds, RECYCLE_FDS)
        worker.alive = False


def on_starting(server):
    server.log.info(
        "gop sizing: pool=%s workers=%s of %s (cores=%s, mem=%sMB -> mem allows %s, pool limit %s), "
        "threads=%s, worker_connections=%s, class=%s, recycle past rss %s-%sMB, %s open files "
        "or %s+%s requests",
        POOL or "single", workers, _box_workers, _cores_found,
        int(_mem_found) if _mem_found else "unknown",
        _by_mem, f"{int(_pool_limit)}MB" if _pool_limit else "none", threads, worker_connections, worker_class,
        max(int(RECYCLE_RSS_MB * 0.85), _RSS_FLOOR_MB) if RECYCLE_RSS_MB else None,
        RECYCLE_RSS_MB, RECYCLE_FDS, max_requests, max_requests_jitter,
    )
