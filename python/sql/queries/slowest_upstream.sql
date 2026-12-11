-- Slowest upstream calls, last 24 hours: by target, with failures
SELECT target, service, count(*)::int AS calls,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric)::int AS p95_ms,
       max(duration_ms)::int AS max_ms,
       count(*) FILTER (WHERE NOT ok)::int AS failed
FROM gop.upstream_log
WHERE ts > now() - interval '24 hours'
GROUP BY 1, 2
ORDER BY p95_ms DESC NULLS LAST
LIMIT 100
