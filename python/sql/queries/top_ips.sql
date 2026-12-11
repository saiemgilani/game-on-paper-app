-- Top IPs, last 24 hours: requests, routes touched, refusals and errors
SELECT ip, count(*)::int AS requests, count(DISTINCT route_pattern)::int AS routes,
       count(*) FILTER (WHERE status = 429)::int AS rate_limited,
       count(*) FILTER (WHERE status >= 400 AND status < 500)::int AS client_errors,
       count(*) FILTER (WHERE status >= 500)::int AS server_errors,
       left(max(ua), 80) AS user_agent
FROM gop.request_log
WHERE ts > now() - interval '24 hours' AND ip IS NOT NULL
GROUP BY 1
ORDER BY requests DESC
LIMIT 100
