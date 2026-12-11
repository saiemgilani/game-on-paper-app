-- Web vitals by page, last 7 days: p75 per metric (pages with 20 or more samples)
SELECT path, name AS metric, count(*)::int AS samples,
       round(percentile_cont(0.75) WITHIN GROUP (ORDER BY value)::numeric, 2)::float AS p75
FROM gop.client_event
WHERE type = 'web_vital' AND ts > now() - interval '7 days' AND value IS NOT NULL
GROUP BY 1, 2
HAVING count(*) >= 20
ORDER BY metric, p75 DESC
LIMIT 200
