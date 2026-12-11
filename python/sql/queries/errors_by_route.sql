-- Errors by route, last 7 days: count, last seen, one message
SELECT coalesce(path, '(no path)') AS path, service, count(*)::int AS errors,
       max(ts) AS last_seen, left(max(message), 160) AS sample_message
FROM gop.error_log
WHERE ts > now() - interval '7 days'
GROUP BY 1, 2
ORDER BY errors DESC
LIMIT 100
