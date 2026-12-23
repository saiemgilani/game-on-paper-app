import json
import pathlib
import sys
import time

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from telemetry import _TABLES, Telemetry, _build_sql, stage, stage_json


class FakeConn:
    def __init__(self, log, fail=False):
        self.log, self.fail = log, fail
        self.closed = False

    def cursor(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def executemany(self, sql, rows):
        if self.fail:
            raise RuntimeError("conn refused")
        self.log.append((sql, list(rows)))

    def commit(self):
        pass

    def close(self):
        self.closed = True


def make(fail=False, **kw):
    log = []
    tel = Telemetry(enabled=True, conn_factory=lambda: FakeConn(log, fail), **kw)
    return tel, log


def test_push_flush_batches_by_table():
    tel, log = make()
    tel.push(
        "upstream_log",
        {"target": "espn_pbp", "status": 200, "duration_ms": 12.5, "ok": True},
    )
    tel.push(
        "upstream_log",
        {"target": "espn_pbp", "status": 502, "duration_ms": 40.0, "ok": False},
    )
    out = tel.flush()
    assert out["written"] == 2
    assert len(log) == 1
    sql, rows = log[0]
    assert "gop.upstream_log" in sql
    assert len(rows) == 2


def test_typed_placeholders_for_inet_jsonb_columns():
    tel, log = make()
    tel.push("request_log", {"service": "astro", "ip": "1.2.3.4"})
    tel.push("error_log", {"message": "x", "context": '{"a":1}'})
    tel.push("client_event", {"type": "web_vital", "ip": "1.2.3.4"})
    tel.flush()
    sqls = " ".join(s for s, _ in log)
    assert "%s::inet" in sqls and "%s::jsonb" in sqls
    assert "gop.client_event" in sqls  # python owns ALL five tables now


def test_unknown_table_ignored():
    tel, _ = make()
    tel.push("nope", {"a": 1})
    assert tel.stats()["buffered"] == 0


def test_buffer_caps_and_drops_oldest():
    tel, _ = make(max_buffer=3, batch_rows=100)
    for i in range(5):
        tel.push("system_stat", {"rss_mb": i})
    s = tel.stats()
    assert s["buffered"] == 3 and s["dropped"] == 2


def test_pg_failure_drops_without_raising():
    tel, _ = make(fail=True)
    tel.push("error_log", {"message": "x"})
    out = tel.flush()
    assert out["written"] == 0
    assert tel.stats()["dropped"] == 1


def test_disabled_is_noop():
    tel = Telemetry(enabled=False)
    tel.push("request_log", {"path": "/x"})
    assert tel.flush()["written"] == 0


def test_stage_contextmanager_records_ms():
    timings = {}
    with stage(timings, "espn_fetch"):
        time.sleep(0.01)
    assert timings["espn_fetch_ms"] >= 5


def test_stage_json_strips_the_suffix_and_rounds():
    assert json.loads(stage_json({"espn_fetch_ms": 412.36, "pipeline_ms": 5210})) == {
        "espn_fetch": 412.4,
        "pipeline": 5210.0,
    }
    assert stage_json({}) is None and stage_json(None) is None


def test_stage_ms_is_declared_and_cast_to_jsonb():
    cols = _TABLES["request_log"]
    values = _build_sql("request_log", cols).split("VALUES (")[1].split(",")
    assert values[cols.index("stage_ms")].startswith("%s::jsonb")


def test_push_signals_eager_flush_at_batch_rows():
    tel, _ = make(batch_rows=3)
    for i in range(2):
        tel.push("system_stat", {"rss_mb": i})
    assert not tel._wake.is_set()
    tel.push("system_stat", {"rss_mb": 2})
    assert tel._wake.is_set()


def test_concurrent_flush_failure_counts_all_drops():
    import threading as _t

    tel, _ = make(fail=True, batch_rows=1)
    tel.push("error_log", {"message": "a"})
    tel.push("error_log", {"message": "b"})
    threads = [_t.Thread(target=tel.flush) for _ in range(2)]
    for th in threads:
        th.start()
    for th in threads:
        th.join()
    tel.flush()  # drain anything left
    assert tel.stats()["dropped"] == 2


def test_host_reporter_stays_off_without_fcntl(monkeypatch):
    """Local Windows runs cannot elect a reporter. A missing lock never elects every worker."""
    monkeypatch.delenv("GOP_POOL", raising=False)
    monkeypatch.setitem(sys.modules, "fcntl", None)
    tel = Telemetry.__new__(Telemetry)
    tel._host_lock = None
    assert tel._is_host_reporter() is False
    assert tel._host_lock is False
    assert tel._is_host_reporter() is False


@pytest.mark.skipif(sys.platform == "win32", reason="the deployed host election requires POSIX flock and /tmp")
def test_host_reporter_is_exclusive_and_sane(monkeypatch):
    """Exactly one worker emits python-host rows, and the values are plausible.

    Guards the election: an earlier pid-based version elected nobody under
    gunicorn, because the arbiter owns pid 1 and never runs this loop.
    """
    import telemetry as tmod

    monkeypatch.delenv("GOP_POOL", raising=False)
    rows = []
    tel = tmod.Telemetry.__new__(tmod.Telemetry)
    tel._host_lock = None
    tel.push = lambda table, row: rows.append((table, row))
    assert tel._is_host_reporter() is True

    # a second "worker" (fresh state, same lock file) must not also report
    other = tmod.Telemetry.__new__(tmod.Telemetry)
    other._host_lock = None
    assert other._is_host_reporter() is False

    tel._sample_host()
    assert rows, "elected worker emitted nothing"
    table, row = rows[0]
    assert table == "system_stat"
    assert row["service"] == "python-host"
    assert row["heap_mb"] >= 1                      # core count
    assert row["cpu_pct"] is None or row["cpu_pct"] >= 0


class SchemaConn(FakeConn):
    """A connection whose gop.request_log is the pre-migration 15-column table.

    Postgres rejects an INSERT naming a column that does not exist, and
    ``flush`` drops the whole batch on any error -- so a telemetry column added
    ahead of its migration costs every row of that table, not just its own
    field. This is that database.
    """

    LIVE = {
        "request_log": [c for c in _TABLES["request_log"] if not c.startswith("qa_")],
        "upstream_log": list(_TABLES["upstream_log"]),
    }

    def __init__(self, log):
        super().__init__(log)
        self.rows = None

    def execute(self, sql, params=None):
        assert "information_schema.columns" in sql
        self.rows = [(t, c) for t, cols in self.LIVE.items() for c in cols]

    def fetchall(self):
        return self.rows

    def executemany(self, sql, rows):
        named = sql.split("(", 1)[1].split(")", 1)[0].split(",")
        unknown = [c for c in named if c not in self.LIVE.get(sql.split()[2].split(".")[1], [])]
        if unknown:
            raise RuntimeError(f'column "{unknown[0]}" of relation does not exist')
        self.log.append((sql, list(rows)))


def test_a_column_the_live_table_lacks_costs_only_that_column():
    log = []
    tel = Telemetry(enabled=True, conn_factory=lambda: SchemaConn(log))
    tel.push("request_log", {"service": "python", "path": "/cfb/1/process", "status": 200,
                             "duration_ms": 12.0, "qa_ok": False, "qa_errors": 2,
                             "qa_rules": ["score.monotone"]})
    out = tel.flush()
    assert out["written"] == 1 and out["dropped"] == 0
    sql, rows = log[0]
    assert "qa_ok" not in sql and "duration_ms" in sql
    assert len(rows[0]) == len(SchemaConn.LIVE["request_log"])


def test_the_probe_is_one_query_per_connection():
    log = []
    conns = []

    def factory():
        c = SchemaConn(log)
        conns.append(c)
        return c

    tel = Telemetry(enabled=True, conn_factory=factory)
    for _ in range(3):
        tel.push("request_log", {"service": "python", "status": 200})
        tel.flush()
    assert len(conns) == 1 and len(log) == 3


def test_a_probe_that_fails_falls_back_to_the_declared_columns():
    log = []

    class NoProbe(FakeConn):
        def execute(self, *a):
            raise RuntimeError("information_schema denied")

    tel = Telemetry(enabled=True, conn_factory=lambda: NoProbe(log))
    tel.push("upstream_log", {"target": "espn_pbp", "status": 200, "ok": True})
    assert tel.flush()["written"] == 1
    assert "qa" not in log[0][0]  # upstream_log has no qa columns either way
    assert log[0][0].count(",") == len(_TABLES["upstream_log"]) * 2 - 2


def test_a_probe_that_fails_never_names_a_probe_only_column():
    # an un-migrated request_log would reject the INSERT and drop the whole batch
    log = []

    class NoProbe(FakeConn):
        def execute(self, *a):
            raise RuntimeError("information_schema denied")

    tel = Telemetry(enabled=True, conn_factory=lambda: NoProbe(log))
    tel.push("request_log", {"path": "/nba/1/process", "stage_ms": '{"process": 1.0}'})
    assert tel.flush()["written"] == 1
    cols = log[0][0].split("(", 1)[1].split(")", 1)[0].split(",")
    assert "path" in cols and "stage_ms" not in cols


def test_a_table_the_live_database_lacks_drops_its_rows_and_keeps_the_connection():
    # sql/2026-12-11_signin_log.sql is applied by hand after the code deploys: until then the probe sees no
    # gop.signin_log, and an INSERT into it would fail and reset the connection on every flush
    log = []
    conns = []

    def factory():
        c = SchemaConn(log)
        conns.append(c)
        return c

    tel = Telemetry(enabled=True, conn_factory=factory)
    tel.push("signin_log", {"who": "a" * 32, "step": "signin", "method": "email", "ok": True})
    tel.push("upstream_log", {"target": "espn_pbp", "status": 200, "ok": True})
    out = tel.flush()
    assert out == {"written": 1, "dropped": 1}
    assert len(conns) == 1 and len(log) == 1 and "gop.upstream_log" in log[0][0]


def test_a_table_created_while_the_process_is_up_is_picked_up_without_a_restart(monkeypatch):
    # no INSERT fails while the table is missing, so nothing reconnects: the probe has to run again on its own
    monkeypatch.setattr(SchemaConn, "LIVE", dict(SchemaConn.LIVE))
    tel = Telemetry(enabled=True, conn_factory=lambda: SchemaConn(log))
    log = []
    row = {"who": "a" * 32, "step": "signin", "method": "email", "ok": True}
    tel.push("signin_log", row)
    assert tel.flush() == {"written": 0, "dropped": 1}
    SchemaConn.LIVE["signin_log"] = list(_TABLES["signin_log"])  # the migration is applied
    tel.push("signin_log", row)
    assert tel.flush() == {"written": 0, "dropped": 2}  # probed moments ago: not yet
    tel._probed_at -= 301
    tel.push("signin_log", row)
    assert tel.flush() == {"written": 1, "dropped": 2}  # five minutes on: it looks before it drops
    assert "gop.signin_log" in log[0][0]


def test_customer_seen_is_written_once():
    # every sign-in sends the row again; the first one is the first-seen date
    assert _build_sql("customer_seen", _TABLES["customer_seen"]).endswith("VALUES (%s,%s) ON CONFLICT DO NOTHING")
    tel, log = make()
    tel.push("customer_seen", {"who": "a" * 32, "source": "signin"})
    assert tel.flush()["written"] == 1
    assert log[0][1] == [("a" * 32, "signin")]  # no ts column: first_seen is the table's default


# --- caller attribution: the visitor the Worker forwards on /process ---------------------------
class _Req:
    def __init__(self, headers, remote_addr="172.18.0.1"):
        self.headers, self.remote_addr = headers, remote_addr


def test_caller_uses_forwarded_visitor_only_when_authed():
    from telemetry import caller

    fwd = {"X-GOP-Client-IP": "67.183.195.118", "X-GOP-Client-UA": "crawler/1", "X-GOP-Page": "/game/401", "User-Agent": "worker"}
    assert caller(_Req(fwd), True) == ("67.183.195.118", "crawler/1", "/game/401")
    # unauthenticated: a forged header must not override the real peer
    assert caller(_Req(fwd), False) == ("172.18.0.1", "worker", None)


def test_caller_rejects_a_bad_ip_and_keeps_the_peer():
    from telemetry import caller

    fwd = {"X-GOP-Client-IP": "not-an-ip", "X-GOP-Client-UA": "x", "X-GOP-Page": "/p"}
    assert caller(_Req(fwd), True)[0] == "172.18.0.1"
    assert caller(_Req({"X-GOP-Client-IP": " 2a06:98c0::1 ", "X-GOP-Client-UA": ""}), True)[0] == "2a06:98c0::1"


def test_caller_without_forwarded_headers_is_the_direct_peer():
    from telemetry import caller

    assert caller(_Req({"User-Agent": "curl", "Referer": "gameonpaper.com"}), True) == ("172.18.0.1", "curl", "gameonpaper.com")


def test_the_light_pool_never_reports_the_host(monkeypatch):
    # its container has its own /tmp, so it would win its own lock and double every python-host row
    import pytest
    import telemetry as tmod

    monkeypatch.setenv("GOP_POOL", "light")
    # pytest.fail is a BaseException, so the election's `except Exception` can't swallow it
    monkeypatch.setattr(tmod.os, "open", lambda *a, **k: pytest.fail("the light pool took the host lock"))
    monkeypatch.setitem(sys.modules, "fcntl", type(sys)("fcntl"))  # importable on any OS, so os.open is reached
    tel = tmod.Telemetry.__new__(tmod.Telemetry)
    tel._host_lock = None
    assert tel._is_host_reporter() is False


def test_client_event_tier_is_written_once_the_live_table_has_it():
    # sql/2026-12-11_client_event_tier.sql: before it, client_event rows keep flowing without tier
    declared = list(_TABLES["client_event"])
    for live, want in (([c for c in declared if c != "tier"], None), (declared, ["plus", None])):
        class Conn(SchemaConn):
            LIVE = {"client_event": live}

        log = []
        tel = Telemetry(enabled=True, conn_factory=lambda: Conn(log))
        tel.push("client_event", {"type": "feature:plus", "tier": "plus", "name": "Share Card"})
        tel.push("client_event", {"type": "web_vital", "name": "LCP", "value": 2100})
        out = tel.flush()
        assert out["written"] == 2 and out["dropped"] == 0
        sql, rows = log[0]
        cols = sql.split("(", 1)[1].split(")", 1)[0].split(",")
        if want is None:
            assert "tier" not in cols
        else:
            assert [r[cols.index("tier")] for r in rows] == want


def test_a_probe_that_fails_never_names_tier():
    log = []

    class NoProbe(FakeConn):
        aborted = False

        def execute(self, *a):
            self.aborted = True  # as Postgres does: the transaction is aborted until a rollback
            raise RuntimeError("information_schema denied")

        def rollback(self):
            self.aborted = False

        def executemany(self, sql, rows):
            if self.aborted:
                raise RuntimeError("current transaction is aborted")
            super().executemany(sql, rows)

    tel = Telemetry(enabled=True, conn_factory=lambda: NoProbe(log))
    tel.push("client_event", {"type": "feature:plus", "tier": "plus", "name": "Share Card"})
    assert tel.flush()["written"] == 1
    assert "tier" not in log[0][0].split("(", 1)[1].split(")", 1)[0].split(",")
