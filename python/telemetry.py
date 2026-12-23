"""GOP telemetry: in-memory buffer + batched INSERTs into the gop schema.

Python is the SINGLE Postgres client for GOP telemetry: it writes its own
events and everything the Astro frontend ships to POST /gop/ingest.
FAIL-OPEN: nothing here may raise into a request path or crash the worker.
"""

import ipaddress
import json
import logging
import os
import sys
import threading
import time
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone

_TABLES = {
    "request_log": [
        "ts",
        "service",
        "method",
        "path",
        "route_pattern",
        "status",
        "duration_ms",
        "ip",
        "ua",
        "referrer",
        "game_id",
        "bytes_out",
        "cache_status",
        "render_outcome",
        "missing_datasets",
        # data-quality signal for this response (python/qa.py). Null for every
        # row the Astro side ships and for a game the gate could not speak on.
        "qa_ok",
        "qa_errors",
        "qa_warnings",
        "qa_source",
        "qa_fallback",
        "qa_rules",
        # per-stage wall ms of a /process render ({"espn_fetch": 412.3, "pipeline": 5210.0, ...}),
        # from stage(); null for rows that ran no stage. sql/2026-12-03_request_log_stage_ms.sql
        "stage_ms",
    ],
    "upstream_log": [
        "ts",
        "service",
        "target",
        "status",
        "duration_ms",
        "ok",
        "game_id",
        "error",
    ],
    "game_meta": [
        "game_id",
        "season",
        "week",
        "away_abbr",
        "home_abbr",
        "away_score",
        "home_score",
        "status",
        "kickoff_ts",
        "last_seen",
    ],
    "admin_audit": [
        "ts",
        "actor",
        "action",
        "detail",
        "ok",
    ],
    "dq_boxscore": [
        "ts",
        "game_id",
        "team_id",
        "stat",
        "ours",
        "espn",
        "delta",
        "sdv_py_version",
        "sdv_py_sha",
    ],
    "error_log": [
        "ts",
        "service",
        "level",
        "message",
        "stack",
        "path",
        "game_id",
        "context",
    ],
    # tier: the plan of a feature event, null otherwise (sql/2026-12-11_client_event_tier.sql)
    "client_event": ["ts", "type", "name", "value", "path", "game_id", "ua", "ip", "tier"],
    "system_stat": [
        "ts",
        "service",
        "rss_mb",
        "heap_mb",
        "cpu_pct",
        "event_loop_lag_ms",
        "redis_mem_mb",
    ],
    # customer sign-ins and first-seen dates (sql/2026-12-11_signin_log.sql); `who` is the address (erased by
    # gop.forget_signins when the account is deleted)
    "signin_log": ["ts", "who", "step", "method", "ok", "reason", "ip_net"],
    "customer_seen": ["who", "source"],
}

# Columns whose values arrive as strings but need an explicit cast in the
# INSERT (psycopg sends str as text; PG won't implicitly cast text->inet/jsonb).
_CASTS = {"ip": "::inet", "context": "::jsonb", "kickoff_ts": "::timestamptz", "stage_ms": "::jsonb"}

def _build_sql(table, cols):
    """The INSERT for one table over exactly ``cols``.

    Built per column set rather than once per table, because the set the live
    database accepts is not always the set declared above -- see
    ``Telemetry._probe_columns``.
    """
    sql = "INSERT INTO gop.%s (%s) VALUES (%s)" % (
        table,
        ",".join(cols),
        ",".join("%s" + _CASTS.get(c, "") for c in cols),
    )
    # game_meta is a live-updated dimension, not an append log: the same game is
    # seen by every render, so the insert must be an upsert on game_id.
    if table == "game_meta":
        sql += " ON CONFLICT (game_id) DO UPDATE SET " + ", ".join(
            f"{c} = COALESCE(EXCLUDED.{c}, gop.game_meta.{c})"
            for c in cols
            if c != "game_id"
        )
    # written once per customer; every later sign-in sends the row again
    if table == "customer_seen":
        sql += " ON CONFLICT DO NOTHING"
    return sql


_SQL = {table: _build_sql(table, cols) for table, cols in _TABLES.items()}

# One query, on the first flush of each connection: which of the columns above
# the live database actually has.
_PROBE_SQL = """SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'gop' AND table_name = ANY(%s)"""

# Columns written only once a probe has seen them on the live table. Added after the probe
# existed, so a failed probe must not fall back to naming them: on an un-migrated table that
# INSERT fails and flush drops the whole batch.
_PROBED_ONLY = {"stage_ms", "tier"}

log = logging.getLogger("app.telemetry")


class Telemetry:
    def __init__(
        self,
        dsn=None,
        service="python",
        enabled=None,
        flush_s=5.0,
        max_buffer=5000,
        batch_rows=500,
        conn_factory=None,
    ):
        self.dsn = dsn if dsn is not None else os.environ.get("GOP_PG_DSN")
        if enabled is None:
            enabled = os.environ.get("TELEMETRY_ENABLED", "1") != "0" and bool(
                self.dsn or conn_factory
            )
        self.enabled = enabled
        self.service = service
        self.flush_s = flush_s
        self.max_buffer = max_buffer
        self.batch_rows = batch_rows
        self._conn_factory = conn_factory or self._default_conn
        self._conn = None
        self._buf = deque()  # O(1) evict/drain; list.pop(0) is O(n) under lock
        self._lock = threading.Lock()
        self._flush_lock = (
            threading.Lock()
        )  # serializes flushes; _conn only touched under it
        self._wake = threading.Event()  # signals worker to flush early at batch_rows
        self._live_cols = None  # per-connection probe result; None = not probed yet
        self._probed_at = 0.0  # time.monotonic() of that probe
        self._sql_cache = {}
        self.dropped = 0
        self._started = False
        self._host_lock = (
            None  # None=unknown, False=another worker holds it, int=our fd
        )

    def _default_conn(self):
        import psycopg

        if not self.dsn:
            raise RuntimeError("telemetry requires a database DSN")
        return psycopg.connect(self.dsn, connect_timeout=5)

    def push(self, table, row):
        if not self.enabled or table not in _TABLES:
            return
        with self._lock:
            if len(self._buf) >= self.max_buffer:
                self._buf.popleft()
                self.dropped += 1
            r = dict(row)
            r.setdefault("ts", datetime.now(timezone.utc))
            self._buf.append((table, r))
            buffered = len(self._buf)
        if buffered >= self.batch_rows:
            self._wake.set()  # worker flushes; no PG I/O on request threads

    def _probe_columns(self, conn):
        """Which declared columns the live gop tables actually have.

        A telemetry column is added to ``_TABLES`` in one commit and to the live
        database by a hand-applied migration in another, and the two do not land
        at the same instant. Between them every INSERT names a column the table
        does not have, and since ``flush`` batches per table and drops the batch
        on any error, that costs the WHOLE table -- a qa column nobody has
        created yet would take route timing, cache status and render outcome
        down with it, silently, for as long as the migration is pending.

        So the column set is whatever both sides agree on, probed once per
        connection (a reconnect re-probes, which is how a migration applied
        while the process is up gets picked up). Fail-open: if the probe itself
        fails, fall back to the declared set less ``_PROBED_ONLY``.

        Returns:
            ``{table: set(columns)}``, or ``{}`` when the probe could not run.
        """
        try:
            with conn.cursor() as cur:
                cur.execute(_PROBE_SQL, (list(_TABLES),))
                found = {}
                for table, column in cur.fetchall():
                    found.setdefault(table, set()).add(column)
            return found
        except Exception:
            log.warning("gop telemetry could not read the live column set; using the declared one")
            try:
                conn.rollback()  # a failed statement aborts the transaction: the batch's INSERT would fail with it
            except Exception:
                pass
            return {}

    def _columns(self, table):
        """The declared columns for ``table``, less any the live table lacks."""
        live = (self._live_cols or {}).get(table)
        if live is None and self._live_cols:
            # the probe ran and the table is not there (its migration is pending): no columns, so flush
            # drops the rows instead of failing the INSERT and resetting the connection on every batch,
            # and probes again every few minutes until the table appears
            return ()
        if live is None:  # not probed, or the probe failed
            return tuple(c for c in _TABLES[table] if c not in _PROBED_ONLY)
        return tuple(c for c in _TABLES[table] if c in live)

    def _sql(self, table, cols):
        key = (table, cols)
        if key not in self._sql_cache:
            self._sql_cache[key] = (
                _SQL[table] if tuple(cols) == tuple(_TABLES[table]) else _build_sql(table, cols)
            )
        return self._sql_cache[key]

    def flush(self):
        if not self.enabled:
            return {"written": 0, "dropped": self.dropped}
        with self._flush_lock:  # serialize flushes: _conn check-then-act must not race
            with self._lock:
                batch = [
                    self._buf.popleft()
                    for _ in range(min(self.batch_rows, len(self._buf)))
                ]
            if not batch:
                return {"written": 0, "dropped": self.dropped}
            by_table = {}
            for table, r in batch:
                by_table.setdefault(table, []).append(r)
            written = 0
            for table, rows in by_table.items():
                try:
                    if self._conn is None or getattr(self._conn, "closed", False):
                        self._conn = self._conn_factory()
                        self._live_cols = None
                    # a missing table drops its rows without failing anything, so nothing reconnects: look
                    # again before the drop, at most every 5 minutes, so a migration applied while the process
                    # is up is picked up without a restart
                    if self._live_cols and table not in self._live_cols and time.monotonic() - self._probed_at > 300:
                        self._live_cols = None
                    if self._live_cols is None:
                        self._live_cols = self._probe_columns(self._conn)
                        self._probed_at = time.monotonic()
                    cols = self._columns(table)
                    if not cols:  # the live table has none of our columns
                        log.warning("gop.%s has none of the declared columns; dropped %d rows",
                                    table, len(rows))
                        with self._lock:
                            self.dropped += len(rows)
                        continue
                    values = [tuple(r.get(c) for c in cols) for r in rows]
                    with self._conn.cursor() as cur:
                        cur.executemany(self._sql(table, tuple(cols)), values)
                    self._conn.commit()
                    written += len(rows)
                except Exception:  # fail-open: drop batch, reset connection
                    log.warning(
                        "gop telemetry flush failed; dropped %d rows", len(rows)
                    )
                    with self._lock:
                        self.dropped += len(rows)
                    try:
                        if self._conn is not None:
                            self._conn.close()
                    except Exception:
                        pass
                    self._conn = None
                    self._live_cols = None  # re-probe on the next connection
            return {"written": written, "dropped": self.dropped}

    def stats(self):
        with self._lock:
            return {
                "buffered": len(self._buf),
                "dropped": self.dropped,
                "enabled": self.enabled,
            }

    def log_error(
        self, message, level="error", stack=None, path=None, game_id=None, context=None
    ):
        self.push(
            "error_log",
            {
                "service": self.service,
                "level": level,
                "message": str(message)[:500],
                "stack": str(stack)[:4000] if stack else None,
                "path": str(path)[:300] if path else None,
                "game_id": game_id,
                "context": json.dumps(context) if context else None,
            },
        )

    def _sample_system(self):
        """Emit one per-worker sample, plus a host-level sample from one worker.

        VmRSS/process_time are per-PROCESS: under gunicorn every worker reports
        its own numbers as service='python', so those rows alone cannot answer
        "is the box saturated?". The lowest-PID worker additionally emits a
        service='python-host' row carrying loadavg and host memory, which is
        what capacity planning actually needs.
        """
        try:
            rss_mb = cpu_pct = None
            try:
                with open("/proc/self/status") as f:
                    for line in f:
                        if line.startswith("VmRSS:"):
                            rss_mb = float(line.split()[1]) / 1024.0
                            break
            except OSError:
                pass
            now_cpu, now_t = time.process_time(), time.monotonic()
            last = getattr(self, "_last_cpu", None)
            if last:
                dt_wall = now_t - last[1]
                if dt_wall > 0:
                    cpu_pct = 100.0 * (now_cpu - last[0]) / dt_wall
            self._last_cpu = (now_cpu, now_t)
            self.push(
                "system_stat",
                {
                    "service": self.service,
                    "rss_mb": rss_mb,
                    "heap_mb": None,
                    "cpu_pct": cpu_pct,
                    "event_loop_lag_ms": None,
                    "redis_mem_mb": None,
                },
            )
            self._sample_host()
        except Exception:
            pass

    def _is_host_reporter(self):
        """True in exactly one worker, decided by an flock held for the process life.

        Not "lowest pid": under gunicorn the arbiter is pid 1 and it never runs
        this loop, so a pid comparison would elect nobody. The lock is held on
        an fd we keep open; if that worker is recycled the kernel drops the lock
        and the next worker to tick picks the job up.
        """
        if self._host_lock is not None:
            return self._host_lock is not False
        if os.getenv("GOP_POOL", "").strip().lower() == "light":
            # each container has its own /tmp, so the heavy pool reports the host once for both
            self._host_lock = False
            return False
        if sys.platform == "win32":
            self._host_lock = False
            return False
        try:
            import fcntl

            fd = os.open("/tmp/.gop-host-reporter.lock", os.O_CREAT | os.O_RDWR, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                os.close(fd)
                self._host_lock = False
                return False
            self._host_lock = fd  # keep the fd open to hold the lock
            return True
        except Exception:
            self._host_lock = False
            return False

    def _sample_host(self):
        """Host-wide load + memory, emitted by a single elected worker.

        Exactly one worker reports, elected as the lowest live pid, so a
        recycled worker just hands the job to the next one. cpu_pct here is
        loadavg(1m) normalised to core count, so 100 means 'fully committed'
        regardless of how many workers are configured.
        """
        try:
            if not self._is_host_reporter():
                return
            cores = os.cpu_count() or 1
            load1 = None
            try:
                with open("/proc/loadavg") as f:
                    load1 = float(f.read().split()[0])
            except (OSError, ValueError):
                pass
            mem_used_mb = None
            try:
                info = {}
                with open("/proc/meminfo") as f:
                    for line in f:
                        k, _, v = line.partition(":")
                        info[k] = float(v.split()[0]) / 1024.0
                total = info.get("MemTotal")
                avail = info.get("MemAvailable")
                if total is not None and avail is not None:
                    mem_used_mb = total - avail
            except (OSError, ValueError):
                pass
            self.push(
                "system_stat",
                {
                    "service": "python-host",
                    "rss_mb": mem_used_mb,
                    "heap_mb": float(cores),
                    "cpu_pct": (100.0 * load1 / cores) if load1 is not None else None,
                    "event_loop_lag_ms": None,
                    "redis_mem_mb": None,
                },
            )
        except Exception:
            pass

    def start(self):
        if not self.enabled or self._started:
            return
        self._started = True

        def run():
            last_sample = 0.0
            while True:
                self._wake.wait(timeout=self.flush_s)  # early wakeup at batch_rows
                self._wake.clear()
                if time.monotonic() - last_sample >= 30.0:  # time-based: eager
                    self._sample_system()  # wakeups would skew a counter
                    last_sample = time.monotonic()
                try:
                    self.flush()
                except Exception:
                    pass

        threading.Thread(target=run, daemon=True, name="gop-telemetry").start()


@contextmanager
def stage(timings, name):
    t0 = time.perf_counter()
    try:
        yield
    finally:
        timings[name + "_ms"] = (time.perf_counter() - t0) * 1000.0


def stage_json(timings):
    """``stage()``'s ``{"<name>_ms": ms}`` as the ``stage_ms`` jsonb text: names without the
    suffix, 0.1 ms resolution; None when nothing was timed."""
    if not timings:
        return None
    return json.dumps({k.removesuffix("_ms"): round(float(v), 1) for k, v in timings.items()})


def _valid_ip(v):
    """``v`` if it parses as an IP address, else None (``ip`` is cast ``::inet``, and one
    bad value fails the whole batch insert)."""
    try:
        return str(ipaddress.ip_address((v or "").strip()))
    except ValueError:
        return None


def caller(request, authed):
    """(ip, ua, referrer) for a request_log row: the visitor the Worker forwarded when the
    request passed the bearer check, else the direct peer (the Worker or nginx)."""
    h = request.headers
    if authed and h.get("X-GOP-Client-UA") is not None:
        return (
            _valid_ip(h.get("X-GOP-Client-IP")) or request.remote_addr,
            (h.get("X-GOP-Client-UA") or "")[:400],
            (h.get("X-GOP-Page") or "")[:400] or None,
        )
    return (
        request.remote_addr,
        (h.get("User-Agent") or "")[:400],
        (h.get("Referer") or "")[:400] or None,
    )


def init_flask(app, tel):
    """Register request hooks. Imported lazily so unit tests don't need flask."""
    from flask import g, request

    @app.before_request
    def _gop_before():
        g.gop_t0 = time.perf_counter()
        g.gop_meta = {}

    @app.after_request
    def _gop_after(response):
        try:
            if request.path.startswith("/gop/"):
                return response  # don't log telemetry's own traffic
            meta = getattr(g, "gop_meta", {}) or {}
            ip, ua, referrer = caller(request, getattr(g, "gop_authed", False))
            tel.push(
                "request_log",
                {
                    "service": tel.service,
                    "method": request.method,
                    "path": request.path[:300],
                    "route_pattern": str(request.url_rule)
                    if request.url_rule
                    else request.path[:300],
                    "status": response.status_code,
                    "duration_ms": (
                        time.perf_counter() - getattr(g, "gop_t0", time.perf_counter())
                    )
                    * 1000.0,
                    "ip": ip,
                    "ua": ua,
                    "referrer": referrer,
                    "game_id": meta.get("game_id"),
                    "bytes_out": response.content_length,
                    "cache_status": meta.get("cache_status"),
                    "render_outcome": meta.get("render_outcome"),
                    "missing_datasets": meta.get("missing_datasets"),
                    "qa_ok": meta.get("qa_ok"),
                    "qa_errors": meta.get("qa_errors"),
                    "qa_warnings": meta.get("qa_warnings"),
                    "qa_source": meta.get("qa_source"),
                    "qa_fallback": meta.get("qa_fallback"),
                    "qa_rules": meta.get("qa_rules"),
                    "stage_ms": stage_json(meta.get("timings")),
                },
            )
        except Exception:
            pass
        return response


TEL = Telemetry()
