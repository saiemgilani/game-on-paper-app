-- Feature events by tier, last 30 days (client_event rows typed feature:<tier>)
-- The rows are written by astro/src/utils/track.ts (#778): there are none until that is deployed.
SELECT name AS event, split_part(type, ':', 2) AS tier, count(*)::int AS events,
       count(DISTINCT ts::date)::int AS days_seen, max(ts) AS last_seen
FROM gop.client_event
WHERE type LIKE 'feature:%' AND ts > now() - interval '30 days'
GROUP BY 1, 2
ORDER BY event, events DESC
LIMIT 500
