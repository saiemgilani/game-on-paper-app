-- Sign-ins by method and day, last 30 days: link requests and sign-ins, ok and failed
SELECT ts::date AS day, step, method,
       count(*) FILTER (WHERE ok)::int AS ok,
       count(*) FILTER (WHERE NOT ok)::int AS failed
FROM gop.signin_log
WHERE ts > now() - interval '30 days'
GROUP BY 1, 2, 3
ORDER BY day DESC, step, method
LIMIT 500
