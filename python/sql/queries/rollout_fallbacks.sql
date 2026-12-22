-- Measured processor responses only. No classified rows is unknown coverage.
SELECT date_trunc('day', ts AT TIME ZONE 'UTC') AS day_utc,
       count(*) AS classified,
       count(*) FILTER (WHERE qa_fallback) AS fallbacks,
       round(100.0 * count(*) FILTER (WHERE qa_fallback) / count(*), 2) AS fallback_pct
FROM gop.request_log
WHERE ts >= now() - interval '7 days'
  AND qa_fallback IS NOT NULL
GROUP BY 1
ORDER BY 1 DESC
LIMIT 8
