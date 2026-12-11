"""GOP telemetry ingest + admin query endpoints. Guarded by X-GOP-Key.

These endpoints may be internet-reachable when Astro runs on Cloudflare
Workers — the shared key is the gate; unauthenticated requests get 401 and
nothing is buffered.
"""

import datetime
import decimal
import hmac
import ipaddress
import json
import logging
import math
import os
import re
import threading

from flask import Blueprint, jsonify, request

from telemetry import TEL, _TABLES

log = logging.getLogger("app.gop_admin")

bp = Blueprint("gop", __name__)

_ro_conn = None
# ponytail: one global lock serializes all admin reads (psycopg3 conns are not
# thread-safe for concurrent cursors); per-thread conns if dashboards pile up
_ro_lock = threading.Lock()


def _authed():
    key = os.environ.get("GOP_INGEST_KEY")
    # bytes, not str: compare_digest raises on a non-ASCII str, which made a header like "X-GOP-Key: é" a 500
    return bool(key) and hmac.compare_digest(
        (request.headers.get("X-GOP-Key") or "").encode(), key.encode()
    )


@bp.route("/gop/ingest", methods=["POST"])
def ingest():
    if not _authed():
        return jsonify({"ok": False}), 401
    body = request.get_json(force=True, silent=True) or {}
    events = body.get("events") or []
    accepted = 0
    for e in events[:200]:
        if not isinstance(e, dict):
            continue
        table, row = e.get("table"), e.get("row")
        if table in _TABLES and isinstance(row, dict):
            row.pop("ts", None)  # server assigns ts; client clocks drift
            ip = row.get("ip")
            if ip is not None:
                try:
                    ipaddress.ip_address(str(ip))
                except ValueError:
                    row["ip"] = None
            TEL.push(table, row)
            accepted += 1
    return jsonify({"ok": True, "accepted": accepted}), 202


_READ_TIMEOUT_MS = 15_000


def _rw_connect(dsn):
    """A short-lived writer connection, for gop.forget_signins only (gop_writer can otherwise only INSERT)."""
    import psycopg

    conn = psycopg.connect(dsn, connect_timeout=5, autocommit=True)
    conn.execute(f"SET statement_timeout = {_READ_TIMEOUT_MS}")
    return conn


def _ro_connect(dsn):
    """The panels' shared read connection. No read waits longer than the Worker does for its answer (15 s at
    most): past that nobody is listening, and the statement would hold _ro_lock against every other panel."""
    import psycopg

    conn = psycopg.connect(dsn, connect_timeout=5, autocommit=True)
    conn.execute(f"SET statement_timeout = {_READ_TIMEOUT_MS}")
    return conn


def _q(sql, params=None, strict=False):
    """Read-only query via gop_reader. Fail-open: [] on any error (None with ``strict``, for a
    caller that must tell a failed read from one with no rows)."""
    global _ro_conn
    fail = None if strict else []
    dsn = os.environ.get("GOP_PG_DSN_RO")
    if not dsn:
        return fail
    with _ro_lock:
        try:
            import psycopg

            if _ro_conn is None or _ro_conn.closed:
                _ro_conn = _ro_connect(dsn)
            with _ro_conn.cursor() as cur:
                cur.execute(sql, params or {})
                cols = [d.name for d in cur.description]
                return [dict(zip(cols, r)) for r in cur.fetchall()]
        except Exception as exc:  # fail-open, but never silently
            log.warning("gop admin query failed: %s", exc)
            try:
                if _ro_conn is not None:
                    _ro_conn.close()
            except Exception:
                pass
            _ro_conn = None
            return fail


def _days(args, default=14, cap=90):
    """The `days` window from a query string, clamped, never a 500.

    `int(args.get("days", 14))` raises on `?days=abc`, which Flask answers 500.
    Admin-only, so not a vulnerability, but it is the same one line in every
    windowed endpoint and this is the one place to get it right.
    """
    try:
        days = int(args.get("days", default))
    except (TypeError, ValueError):
        return default
    return max(1, min(days, cap))


def _overview(args):
    return {
        "reqPerMin": _q("""SELECT date_trunc('minute', ts) AS m, count(*)::int AS n
            FROM gop.request_log WHERE ts > now() - interval '60 minutes' AND service = 'astro'
            GROUP BY 1 ORDER BY 1"""),
        "pct": _q("""SELECT to_timestamp(floor(extract(epoch FROM ts)/300)*300) AS b,
                percentile_cont(0.5)  WITHIN GROUP (ORDER BY duration_ms) AS p50,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95,
                percentile_cont(0.99) WITHIN GROUP (ORDER BY duration_ms) AS p99
            FROM gop.request_log WHERE ts > now() - interval '60 minutes' AND service = 'astro'
            GROUP BY 1 ORDER BY 1"""),
        "statusMix": _q("""SELECT (status/100)::int AS klass, count(*)::int AS n
            FROM gop.request_log WHERE ts > now() - interval '1 hour' GROUP BY 1 ORDER BY 1"""),
        "services": _q("""SELECT DISTINCT ON (service) service, ts, rss_mb, cpu_pct
            FROM gop.system_stat ORDER BY service, ts DESC"""),
        "espn": (
            _q("""SELECT count(*) FILTER (WHERE ok)::int AS oks, count(*)::int AS total
            FROM gop.upstream_log WHERE ts > now() - interval '1 hour' AND target LIKE 'espn%%'""")
            or [{}]
        )[0],
        "telemetry": TEL.stats(),
    }


def _games(args):
    return {
        # one row per live game: matchup, last render outcome, cache intent,
        # ESPN fetch health, and DQ lints flagged today -- the "is tonight
        # healthy" screen. Guard marks are merged in by the panel from the
        # astro-side /admin/api/guards (they live in Workers KV).
        "watchlist": _q("""SELECT gm.game_id,
                gm.away_abbr || ' @ ' || gm.home_abbr AS matchup,
                gm.away_score, gm.home_score, gm.status, gm.last_seen,
                r.req_30m, r.last_req, r.render_outcome, r.cache_status,
                f.espn_status, f.espn_ms,
                coalesce(l.lints_flagged, 0) AS lints_flagged
            FROM gop.game_meta gm
            LEFT JOIN LATERAL (
                SELECT count(*)::int AS req_30m, max(ts) AS last_req,
                    (array_agg(render_outcome ORDER BY ts DESC))[1] AS render_outcome,
                    (array_agg(cache_status ORDER BY ts DESC))[1] AS cache_status
                FROM gop.request_log
                WHERE game_id = gm.game_id::text AND ts > now() - interval '30 minutes'
            ) r ON true
            LEFT JOIN LATERAL (
                SELECT status AS espn_status, duration_ms AS espn_ms
                FROM gop.upstream_log
                -- a recovered stall's latest row is its _retry (astro telemetry.ts TimedFetchExtra.retry)
                WHERE game_id = gm.game_id::text AND target IN ('espn_pbp', 'espn_pbp_retry')
                ORDER BY ts DESC, target DESC LIMIT 1  -- a tie goes to the _retry, pushed after its timeout
            ) f ON true
            LEFT JOIN LATERAL (
                SELECT count(*) FILTER (WHERE delta > 0)::int AS lints_flagged
                FROM gop.dq_boxscore
                WHERE game_id = gm.game_id AND stat LIKE 'lint:%%'
                    AND ts > now() - interval '12 hours'
            ) l ON true
            WHERE gm.status IN ('STATUS_IN_PROGRESS', 'STATUS_HALFTIME',
                'STATUS_END_PERIOD', 'STATUS_DELAYED')
                AND gm.last_seen > now() - interval '6 hours'
            ORDER BY r.req_30m DESC NULLS LAST LIMIT 40"""),
        "gamesAgg": _q("""SELECT game_id, count(*)::int AS req_30m,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95_ms,
                max(ts) AS last_req,
                (count(*) FILTER (WHERE cache_status = 'hit'))::float
                  / nullif(count(*) FILTER (WHERE cache_status IS NOT NULL), 0) AS cache_hit,
                count(*) FILTER (WHERE render_outcome = 'degraded')::int AS degraded,
                count(*) FILTER (WHERE render_outcome = 'failed')::int AS failed
            FROM gop.request_log
            WHERE ts > now() - interval '30 minutes' AND game_id IS NOT NULL
            GROUP BY game_id ORDER BY req_30m DESC LIMIT 25"""),
        "lastFetch": _q("""SELECT DISTINCT ON (game_id) game_id, ts, status, duration_ms, ok
            FROM gop.upstream_log WHERE target IN ('espn_pbp', 'espn_pbp_retry') AND ts > now() - interval '2 hours'
            ORDER BY game_id, ts DESC, target DESC"""),
    }


def _upstream(args):
    return {
        "targets": _q("""SELECT target,
                percentile_cont(0.5)  WITHIN GROUP (ORDER BY duration_ms) AS p50,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95,
                (count(*) FILTER (WHERE ok))::float / nullif(count(*), 0) AS success,
                count(*)::int AS total
            FROM gop.upstream_log WHERE ts > now() - interval '24 hours'
            GROUP BY target ORDER BY target"""),
        "failures": _q("""SELECT date_trunc('hour', ts) AS h,
                count(*) FILTER (WHERE status >= 500)::int AS s5xx,
                count(*) FILTER (WHERE status IS NULL AND ok = false)::int AS timeouts,
                -- the Akamai denial signature: 403/429 episodes stand out as
                -- version-aligned cliffs the way parser regressions do on DQ
                count(*) FILTER (WHERE status IN (403, 429))::int AS blocked
            FROM gop.upstream_log WHERE ts > now() - interval '24 hours' GROUP BY 1 ORDER BY 1"""),
        "slowest": _q("""SELECT u.ts, u.target, u.game_id, u.duration_ms, u.status,
                gm.away_abbr || ' @ ' || gm.home_abbr AS matchup FROM gop.upstream_log u LEFT JOIN gop.game_meta gm ON gm.game_id::text = u.game_id
            WHERE ts > now() - interval '1 hour' ORDER BY duration_ms DESC NULLS LAST LIMIT 10"""),
    }


def _errors(args):
    return {
        "groups": _q("""SELECT e.service, left(e.message, 120) AS signature, count(*)::int AS n,
                max(e.ts) AS last_seen,
                -- game_id and matchup must come from the SAME row (the latest
                -- error), or a multi-game signature links one game while
                -- naming another; both arrays share one deterministic order
                (array_agg(e.game_id ORDER BY e.ts DESC, e.game_id DESC))[1] AS game_id,
                (array_agg(gm.away_abbr || ' @ ' || gm.home_abbr
                           ORDER BY e.ts DESC, e.game_id DESC))[1] AS matchup
            FROM gop.error_log e
            LEFT JOIN gop.game_meta gm ON gm.game_id::text = e.game_id
            WHERE e.ts > now() - interval '24 hours'
            GROUP BY 1, 2 ORDER BY last_seen DESC LIMIT 50"""),
        "recent": _q("""SELECT e.ts, e.service, e.level, e.message, e.stack, e.path, e.game_id,
                gm.away_abbr || ' @ ' || gm.home_abbr AS matchup
            FROM gop.error_log e
            LEFT JOIN gop.game_meta gm ON gm.game_id::text = e.game_id
            ORDER BY e.ts DESC LIMIT 20"""),
    }


# Rows written before this predate the official-conventions reconciliation in
# dq.py (sacks-as-rushes, completions-only pass yards, TD first downs,
# accepted-only penalties) and carry structurally huge deltas under the SAME
# stat names -- mixing them into a window makes every bucket read as broken.
DQ_RECONCILED_SINCE = "2026-09-07"


def _dq(args):
    """Box-vs-official deltas and lints. Stability across sdv_py_sha is the
    signal; a version-aligned shift in a stat's delta distribution is a parser
    regression."""
    days = _days(args, 14)
    return {
        "scorecard": _q(
            """SELECT stat,
                count(*)::int AS n,
                count(*) FILTER (WHERE delta = 0)::int AS exact,
                count(*) FILTER (WHERE abs(delta) <= 2)::int AS close,
                round(avg(delta)::numeric, 2)::float AS mean_delta,
                round(percentile_cont(0.5) WITHIN GROUP (ORDER BY delta)::numeric, 2)::float AS median_delta,
                round(max(abs(delta))::numeric, 1)::float AS worst
            FROM gop.dq_boxscore
            WHERE ts > now() - make_interval(days => %s) AND ts >= %s::timestamptz
                AND delta IS NOT NULL AND stat NOT LIKE 'lint:%%'
            GROUP BY 1 ORDER BY 1""",
            (days, DQ_RECONCILED_SINCE),
        ),
        "by_version": _q(
            """SELECT sdv_py_version, sdv_py_sha, stat,
                count(*)::int AS n, round(avg(delta)::numeric, 2)::float AS mean_delta
            FROM gop.dq_boxscore
            WHERE ts > now() - make_interval(days => %s) AND ts >= %s::timestamptz
                AND delta IS NOT NULL AND stat NOT LIKE 'lint:%%'
            GROUP BY 1, 2, 3 ORDER BY max(ts) DESC, 3 LIMIT 60""",
            (days, DQ_RECONCILED_SINCE),
        ),
        "worst_games": _q(
            """SELECT d.game_id,
                gm.away_abbr || ' @ ' || gm.home_abbr AS matchup,
                max(d.ts) AS checked_at, max(d.sdv_py_sha) AS sdv_py_sha,
                round(sum(abs(d.delta))::numeric, 1)::float AS total_abs_delta,
                count(*) FILTER (WHERE d.delta <> 0)::int AS stats_off
            FROM gop.dq_boxscore d
            LEFT JOIN gop.game_meta gm ON gm.game_id = d.game_id
            WHERE d.ts > now() - make_interval(days => %s) AND d.ts >= %s::timestamptz
                AND d.delta IS NOT NULL AND d.stat NOT LIKE 'lint:%%'
                -- a reprocessed game writes a fresh batch; only its latest counts
                AND d.ts = (SELECT max(ts) FROM gop.dq_boxscore WHERE game_id = d.game_id)
            GROUP BY 1, 2 ORDER BY total_abs_delta DESC LIMIT 25""",
            (days, DQ_RECONCILED_SINCE),
        ),
        "lints": _q(
            """SELECT stat, count(*) FILTER (WHERE delta > 0)::int AS games_flagged,
                sum(delta)::int AS total, max(ts) AS last_seen
            FROM gop.dq_boxscore
            WHERE ts > now() - make_interval(days => %s) AND stat LIKE 'lint:%%'
            GROUP BY 1 ORDER BY 1""",
            (days,),
        ),
        "game": _q(
            """SELECT d.stat, d.team_id, d.ours, d.espn, d.delta
            FROM gop.dq_boxscore d WHERE d.game_id = %s
                AND d.ts = (SELECT max(ts) FROM gop.dq_boxscore WHERE game_id = %s)
            ORDER BY d.team_id NULLS LAST, d.stat""",
            (args.get("game_id", 0), args.get("game_id", 0)),
        )
        if args.get("game_id")
        else [],
    }


def _qa(args):
    """The live data-quality signal, as /admin#qa renders it.

    Every row here comes from ``gop.request_log``'s qa columns, which the
    /process route writes on every request (python/qa.py), so "when was this
    game last checked" and "when was it last rendered" are the same fact and
    cannot drift apart. A game with no qa row is a game served by a deploy
    whose sportsdataverse-py pin has no validation package AND that was not
    live -- not a game that passed.
    """
    days = _days(args, 7)
    return {
        # one row per game: its LAST verdict, with how long ago that was
        "games": _q("""SELECT DISTINCT ON (r.game_id) r.game_id,
                -- request_log has no league column and /process is mounted once
                -- per league ('/cfb/<int:game_id>/process'), so the route
                -- pattern is where the league lives
                split_part(r.route_pattern, '/', 2) AS league,
                gm.away_abbr || ' @ ' || gm.home_abbr AS matchup,
                gm.status, gm.away_score, gm.home_score,
                r.ts AS last_poll,
                extract(epoch FROM now() - r.ts)::int AS age_s,
                r.qa_ok, r.qa_errors, r.qa_warnings, r.qa_source, r.qa_fallback, r.qa_rules
            FROM gop.request_log r
            LEFT JOIN gop.game_meta gm ON gm.game_id::text = r.game_id
            WHERE r.qa_ok IS NOT NULL AND r.ts > now() - interval '24 hours'
            ORDER BY r.game_id, r.ts DESC LIMIT 60"""),
        # per-rule histogram: one row per rule per day, for the matrix
        "rules": _q(
            # the bucket's START INSTANT, as text, not a date: /admin#qa renders
            # the column header in the viewer's timezone and a bare date has no
            # instant to convert. Text rather than a timestamptz so the value
            # crosses jsonify as ISO-8601 instead of an HTTP date string.
            """SELECT rule,
                    to_char(date_trunc('day', ts) AT TIME ZONE 'UTC',
                            'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS day,
                    count(*)::int AS n,
                    count(DISTINCT game_id)::int AS games
                FROM gop.request_log, unnest(qa_rules) AS rule
                WHERE qa_rules IS NOT NULL AND ts > now() - make_interval(days => %s)
                GROUP BY 1, 2 ORDER BY 1, 2""",
            (days,),
        ),
        "totals": (
            _q(
                """SELECT count(*)::int AS checks,
                    count(*) FILTER (WHERE qa_ok)::int AS clean,
                    count(DISTINCT game_id)::int AS games,
                    count(*) FILTER (WHERE qa_fallback)::int AS fallbacks
                FROM gop.request_log
                WHERE qa_ok IS NOT NULL AND ts > now() - make_interval(days => %s)""",
                (days,),
            )
            or [{}]
        )[0],
        "days": days,
    }


def _audit(args):
    return {
        "recent": _q("""SELECT ts, actor, action, detail, ok
            FROM gop.admin_audit ORDER BY ts DESC LIMIT 100"""),
    }


def _traffic(args):
    return {
        "routes": _q("""SELECT route_pattern, count(*)::int AS n,
                percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) AS p95
            FROM gop.request_log WHERE ts > now() - interval '1 hour' AND service = 'astro'
            GROUP BY 1 ORDER BY n DESC LIMIT 15"""),
        "ips": _q("""SELECT ip::text AS ip, count(*)::int AS n,
                count(*) FILTER (WHERE status BETWEEN 400 AND 499)::int AS c4xx, max(ua) AS ua
            FROM gop.request_log WHERE ts > now() - interval '1 hour' AND ip IS NOT NULL
            GROUP BY ip ORDER BY n DESC LIMIT 15"""),
        "vitals": _q("""SELECT name, percentile_cont(0.75) WITHIN GROUP (ORDER BY value) AS p75
            FROM gop.client_event WHERE type = 'web_vital' AND ts > now() - interval '24 hours'
            GROUP BY name"""),
    }


def _system(args):
    return {
        "series": _q("""SELECT date_trunc('minute', ts) AS m, service,
            avg(rss_mb) AS rss_mb, avg(cpu_pct) AS cpu_pct
        FROM gop.system_stat WHERE ts > now() - interval '6 hours'
        GROUP BY 1, 2 ORDER BY 1""")
    }


def _page(args):
    p = {"gid": args.get("game_id") or None, "route": args.get("route") or None}
    return {
        "outcomes": _q(
            """SELECT coalesce(render_outcome, 'ok') AS outcome, count(*)::int AS n
            FROM gop.request_log WHERE ts > now() - interval '1 hour'
              AND (%(gid)s::text IS NULL OR game_id = %(gid)s)
              AND (%(route)s::text IS NULL OR route_pattern = %(route)s)
            GROUP BY 1""",
            p,
        ),
        "missing": _q(
            """SELECT unnest(missing_datasets) AS dataset, count(*)::int AS n
            FROM gop.request_log
            WHERE ts > now() - interval '24 hours' AND missing_datasets IS NOT NULL
              AND (%(gid)s::text IS NULL OR game_id = %(gid)s)
              AND (%(route)s::text IS NULL OR route_pattern = %(route)s)
            GROUP BY 1 ORDER BY 2 DESC""",
            p,
        ),
        "errors": _q(
            """SELECT ts, service, message FROM gop.error_log
            WHERE ts > now() - interval '24 hours' AND (%(gid)s::text IS NULL OR game_id = %(gid)s)
            ORDER BY ts DESC LIMIT 10""",
            p,
        ),
        "latest": (
            _q(
                """SELECT ts, render_outcome, missing_datasets FROM gop.request_log
            WHERE (%(gid)s::text IS NULL OR game_id = %(gid)s)
              AND render_outcome IN ('degraded', 'failed')
            ORDER BY ts DESC LIMIT 1""",
                p,
            )
            or [None]
        )[0],
    }


# astro utils/pro.ts isEmail, exactly: what the Worker logs, this must take back to erase. JavaScript's \s spelled
# out (Python's also matches \x1c-\x1f and \x85, and not \ufeff).
_JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_EMAIL = re.compile(f"[^{_JS_SPACE}@;,]+@[^{_JS_SPACE}@;,]+\\.[^{_JS_SPACE}@;,]+")


def _is_addr(s):
    """An address isEmail would take (254 characters at most)."""
    return len(s) <= 254 and _EMAIL.fullmatch(s) is not None
# customerKey, what error_log.context carries for a signed-in visitor
_KEY = re.compile(r"[0-9a-f]{32}")


def _text(v):
    """A body field as text; anything else (a list, a number) is no value, never its repr."""
    return v if isinstance(v, str) else ""


def _iso(v):
    try:
        t = datetime.datetime.fromisoformat(_text(v).replace("Z", "+00:00"))
        return t if t.tzinfo else None
    except ValueError:
        return None


@bp.route("/gop/forget", methods=["POST"])
def forget():
    """Erase an address's sign-in rows (account deletion), or move them to `to` (email change). 200 once the
    database has taken it, or when there is nothing to erase (no writer DSN, or the tables were never made); 503
    when it could not be reached or the function is missing beside the tables, so the Worker keeps the request for
    its nightly retry. 400 (a request that can never succeed) the Worker drops."""
    if not _authed():
        return jsonify({"ok": False}), 401
    body = request.get_json(force=True, silent=True) or {}
    who, to, until = _text(body.get("who")), body.get("to"), _iso(body.get("until"))
    if not _is_addr(who) or (to is not None and not _is_addr(_text(to))) or until is None:
        return jsonify({"ok": False, "error": "who, to and until"}), 400
    dsn = os.environ.get("GOP_PG_DSN")
    if not dsn:
        return jsonify({"ok": True, "rows": 0})
    try:
        with _rw_connect(dsn) as conn:
            fn, made = conn.execute(
                "SELECT to_regprocedure('gop.forget_signins(text,text,timestamptz)') IS NOT NULL,"
                " to_regclass('gop.signin_log') IS NOT NULL"
            ).fetchone()
            if not made:
                return jsonify({"ok": True, "rows": 0})  # the log was never set up: nothing stored
            if not fn:  # rows but no way to erase them: keep the request until the function is applied
                return jsonify({"ok": False}), 503
            n = conn.execute("SELECT gop.forget_signins(%s, %s, %s)", (who, to, until)).fetchone()[0]
    except Exception as exc:
        log.warning("gop forget failed: %s", type(exc).__name__)  # the type only: the message can carry the address
        return jsonify({"ok": False}), 503
    return jsonify({"ok": True, "rows": n})


def _signin_setup():
    """Whether sql/2026-12-11_signin_log.sql has been applied (the panel says "not set up" until then).

    None when the database could not be asked (no read-only DSN, or it is down): _q is fail-open.
    """
    rows = _q("SELECT to_regclass('gop.signin_log') IS NOT NULL AS ok", strict=True)
    return bool(rows[0]["ok"]) if rows else None


def _customers(args):
    """First-seen and sign-in summary for the customers on one page of the Customers tab.

    `who` is a comma-joined list of addresses, sent in a POST body. `recent` is everyone's latest attempts.
    """
    who = [w for w in _text(args.get("who")).split(",") if _is_addr(w)][:100]
    setup = _signin_setup()
    empty = {"setup": setup, "seen": [], "signins": [], "recent": [], "week": []}
    if not setup:
        return empty
    out = {
        "setup": True,
        "seen": _q("SELECT who, first_seen, source FROM gop.customer_seen WHERE who = ANY(%(who)s)",
                   {"who": who}, strict=True) if who else [],
        "signins": _q("""SELECT who, max(ts) FILTER (WHERE ok AND step = 'signin') AS last_ok,
                count(*) FILTER (WHERE NOT ok AND ts > now() - interval '7 days')::int AS failed_7d
            FROM gop.signin_log WHERE who = ANY(%(who)s) GROUP BY who""", {"who": who}, strict=True) if who else [],
        "recent": _q("""SELECT ts, who, step, method, ok, reason, ip_net
            FROM gop.signin_log ORDER BY ts DESC LIMIT 50""", strict=True),
        "week": _q("""SELECT step, method, ok, count(*)::int AS n
            FROM gop.signin_log WHERE ts > now() - interval '7 days' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3""", strict=True),
    }
    # a read that failed after the setup check is not "no sign-ins": the tab says the database did not answer
    return {**empty, "setup": None} if any(v is None for v in out.values()) else out


def _customer(args):
    """One customer's sign-in attempts (`who`, the address) and the errors logged while they were signed in
    (`key`, their customerKey, which is what error_log carries)."""
    who, key = _text(args.get("who")), _text(args.get("key"))
    if not _is_addr(who):
        return {"setup": False, "seen": None, "signins": [], "errors": []}
    p = {"who": who}
    setup = _signin_setup()
    seen = _q("SELECT first_seen, source FROM gop.customer_seen WHERE who = %(who)s", p, strict=True) if setup else []
    signins = _q("""SELECT ts, step, method, ok, reason, ip_net FROM gop.signin_log
        WHERE who = %(who)s ORDER BY ts DESC LIMIT 50""", p, strict=True) if setup else []
    # error_log rows carry the hash only for a signed-in visitor (astro middleware.ts, api/client-log.ts).
    # Fail-open like the Errors tab: this read failing must not hide the sign-ins that did load.
    errors = _q("""SELECT ts, service, level, message, path FROM gop.error_log
        WHERE ts > now() - interval '30 days' AND context->>'who' = %(key)s
        ORDER BY ts DESC LIMIT 20""", {"key": key}) if _KEY.fullmatch(key) else []
    if seen is None or signins is None:  # a failed read is not "no attempts"
        return {"setup": None, "seen": None, "signins": [], "errors": errors}
    return {"setup": setup, "seen": (seen or [None])[0], "signins": signins, "errors": errors}


# ---- the Queries tab: a fixed list of named SQL files, nothing typed by anyone ----
_QUERY_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sql", "queries")
_QUERY_NAME = re.compile(r"[a-z0-9_]{1,60}")
_QUERY_ROWS = 1000
_QUERY_TIMEOUT_MS = 5000


def _query_files():
    """name -> path of every sql/queries/*.sql (the list is the directory: adding a query is adding a file)."""
    try:
        return {f[:-4]: os.path.join(_QUERY_DIR, f) for f in sorted(os.listdir(_QUERY_DIR))
                if f.endswith(".sql") and _QUERY_NAME.fullmatch(f[:-4])}
    except OSError:
        return {}


def _query_title(path):
    """A query's first line, a `-- ` comment, is what the tab calls it."""
    try:
        with open(path, encoding="utf-8") as f:
            return f.readline().lstrip("- ").strip()
    except OSError:
        return ""


def _queries(args):
    return {"queries": [{"name": n, "title": _query_title(p) or n} for n, p in _query_files().items()]}


def _cell(v):
    """One result value as JSON: times as ISO-8601 (jsonify alone writes an HTTP date), numerics as numbers,
    jsonb and arrays as JSON text, anything else (inet) as its text."""
    if isinstance(v, float) and not math.isfinite(v):
        return str(v)  # NaN and Infinity are not JSON
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    if isinstance(v, (datetime.datetime, datetime.date)):
        return v.isoformat()
    if isinstance(v, decimal.Decimal):
        return float(v)
    if isinstance(v, (dict, list)):
        return json.dumps(v, default=str)
    return str(v)


def _run_query(sql):
    """One named query through gop_reader, in a read-only transaction with a statement timeout.

    (columns, rows, truncated), or None when it could not run: no read-only DSN, a table that is
    not there yet, or the timeout. The driver loads a whole result before fetchmany cuts it, so every
    file carries its own LIMIT (tests/test_gop_routes.py holds them to it).
    """
    global _ro_conn
    dsn = os.environ.get("GOP_PG_DSN_RO")
    if not dsn:
        return None
    with _ro_lock:
        try:
            import psycopg

            if _ro_conn is None or _ro_conn.closed:
                _ro_conn = _ro_connect(dsn)
            with _ro_conn.transaction(), _ro_conn.cursor() as cur:
                # SET LOCAL: both end with the transaction, so the panels that share this connection keep theirs
                cur.execute(f"SET LOCAL statement_timeout = {_QUERY_TIMEOUT_MS}")
                cur.execute("SET LOCAL transaction_read_only = on")
                cur.execute(sql)
                cols = [d.name for d in cur.description]
                rows = cur.fetchmany(_QUERY_ROWS + 1)
            return cols, [[_cell(v) for v in r] for r in rows[:_QUERY_ROWS]], len(rows) > _QUERY_ROWS
        except Exception as exc:
            log.warning("gop named query failed: %s", exc)
            try:
                if _ro_conn is not None:
                    _ro_conn.close()
            except Exception:
                pass
            _ro_conn = None
            return None


def _query(args):
    """Run one of sql/queries by name. The name picks a file from the directory listing; it is never a path."""
    path = _query_files().get(args.get("name") or "")
    if path is None:
        return {"ok": False, "error": "unknown query"}
    with open(path, encoding="utf-8") as f:
        ran = _run_query(f.read())
    if ran is None:
        return {"ok": False, "error": "The query did not run: the database did not answer, a table it reads is not set up, "
                f"or it passed the {_QUERY_TIMEOUT_MS // 1000} second limit."}
    cols, rows, truncated = ran
    return {"ok": True, "name": args.get("name"), "title": _query_title(path), "columns": cols, "rows": rows,
            "truncated": truncated}


def _digest(args):
    """The last 24 hours in numbers for the daily Discord digest (astro resources/dailyDigest.ts). Each part
    is null when its read failed or its table is not set up, so the digest says "unavailable", never zero."""
    day = "ts > now() - interval '24 hours'"
    # the digest scrubs a message before it cuts it; a message cut here first loses its last run, so half an
    # address or a token is never what is left
    msg = "CASE WHEN length(message) > 300 THEN regexp_replace(left(message, 300), '[^[:space:]]*$', '') ELSE message END"
    setup = _signin_setup()
    signins = _q(f"""SELECT count(*) FILTER (WHERE ok AND step = 'signin')::int AS ok,
            count(*) FILTER (WHERE NOT ok)::int AS failed FROM gop.signin_log WHERE {day}""", strict=True) if setup else None
    # a first entitlement row is a new customer; a first sign-in the log saw is, for the weeks after the table
    # landed, mostly a customer from before it
    customers = _q("""SELECT count(*) FILTER (WHERE source = 'entitlement')::int AS new,
            count(*) FILTER (WHERE source = 'signin')::int AS signin FROM gop.customer_seen
        WHERE first_seen > now() - interval '24 hours'""", strict=True) if setup else None
    return {
        "signins": signins[0] if signins else None,
        "new_customers": customers[0]["new"] if customers else None,
        "first_signins": customers[0]["signin"] if customers else None,
        # a cron task's failure is an error_log row with service 'cron' (astro worker.ts): its own line, not a top error
        "errors": _q(f"""SELECT {msg} AS message, service, count(*)::int AS n FROM gop.error_log
            WHERE {day} AND service <> 'cron' GROUP BY 1, 2 ORDER BY n DESC LIMIT 5""", strict=True),
        "cron_failed": _q(f"""SELECT {msg} AS message, count(*)::int AS n FROM gop.error_log
            WHERE {day} AND service = 'cron' GROUP BY 1 ORDER BY n DESC LIMIT 5""", strict=True),
        "slow": _q(f"""SELECT route_pattern AS route, count(*)::int AS n,
                round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric)::int AS p95_ms
            FROM gop.request_log WHERE {day} AND duration_ms IS NOT NULL AND route_pattern IS NOT NULL
            GROUP BY 1 HAVING count(*) >= 20 ORDER BY p95_ms DESC LIMIT 5""", strict=True),
    }


_ADMIN = {
    "overview": _overview,
    "games": _games,
    "upstream": _upstream,
    "errors": _errors,
    "dq": _dq,
    "qa": _qa,
    "audit": _audit,
    "traffic": _traffic,
    "system": _system,
    "page": _page,
    "customers": _customers,
    "customer": _customer,
    "queries": _queries,
    "query": _query,
    "digest": _digest,
}


@bp.route("/gop/admin/<name>", methods=["GET", "POST"])
def admin(name):
    if not _authed():
        return jsonify({"ok": False}), 401
    fn = _ADMIN.get(name)
    if fn is None:
        return jsonify({"error": "unknown endpoint"}), 404
    # the Customers tab's addresses ride in a POST body, never a URL (which access logs keep)
    if name in ("customers", "customer") and request.method != "POST":
        return jsonify({"error": "POST"}), 405
    body = request.get_json(silent=True) if request.method == "POST" else None
    if name in ("customers", "customer"):  # the body only: a ?who= on the URL is not read
        return jsonify(fn(body if isinstance(body, dict) else {}))
    return jsonify(fn(body if isinstance(body, dict) else request.args))
