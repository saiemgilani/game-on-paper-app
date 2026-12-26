-- ESPN reads that stalled, last 14 days: how many the one retry recovered
-- A first attempt that gets no answer in 10 seconds is tried once more, logged as the target plus '_retry'
-- (astro/src/resources/espn.ts, requestESPN). attempts: every fetch without '_retry', so a retry after a 429 or 5xx
-- counts again. stalled: no answer for the whole 10 seconds (9.9 here); a connection dropped sooner is left out.
-- not_retried: stalled, but the caller had its own deadline or it was already a status retry. retry_refused: answered with
-- an error status; a later status retry or the relay may still have served the read.
-- A request's events are stamped together when they arrive (telemetry.py), so a stall and its retry share a day.
-- The first rows are the whole window; then each day (UTC) that had one.
WITH logged AS (
    SELECT (ts AT TIME ZONE 'UTC')::date AS day, target, ok, status IS NULL AS no_answer,
           status IS NULL AND duration_ms >= 9900 AS stalled, count(*) AS n
    FROM gop.upstream_log
    WHERE ts > now() - interval '14 days'
      AND service = 'astro' AND starts_with(target, 'espn_') AND target <> 'espn_relay'
    GROUP BY 1, 2, 3, 4, 5
), reads AS (
    SELECT day, regexp_replace(target, '_retry$', '') AS target, target ~ '_retry$' AS is_retry, ok, no_answer, stalled, n
    FROM logged
), counts AS (
    SELECT day, target,
           coalesce(sum(n) FILTER (WHERE NOT is_retry), 0)::int AS attempts,
           coalesce(sum(n) FILTER (WHERE NOT is_retry AND stalled), 0)::int AS stalled,
           coalesce(sum(n) FILTER (WHERE is_retry), 0)::int AS retried,
           coalesce(sum(n) FILTER (WHERE is_retry AND ok), 0)::int AS recovered,
           coalesce(sum(n) FILTER (WHERE is_retry AND NOT ok AND NOT no_answer), 0)::int AS retry_refused,
           coalesce(sum(n) FILTER (WHERE is_retry AND no_answer), 0)::int AS retry_no_answer
    FROM reads
    GROUP BY GROUPING SETS ((target), (day, target))
)
SELECT coalesce(day::text, 'all 14 days') AS day_utc, target, attempts, stalled, retried, recovered,
       round(100.0 * recovered / nullif(retried, 0), 1) AS recovered_pct,
       retry_refused, retry_no_answer,
       greatest(stalled - retried, 0) AS not_retried
FROM counts
WHERE stalled > 0 OR retried > 0
ORDER BY day DESC NULLS FIRST, stalled DESC, target
LIMIT 200
