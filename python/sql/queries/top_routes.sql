-- Top routes, last 24 hours: requests, median and p95 time, server errors
SELECT route_pattern AS route, service, count(*)::int AS requests,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::numeric)::int AS p50_ms,
       round(percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)::numeric)::int AS p95_ms,
       count(*) FILTER (WHERE status >= 500)::int AS errors_5xx
FROM gop.request_log
WHERE ts > now() - interval '24 hours'
GROUP BY 1, 2
ORDER BY requests DESC
LIMIT 100
