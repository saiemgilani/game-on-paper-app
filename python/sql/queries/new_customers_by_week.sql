-- New customers by week: first-seen rows, by how they were first seen
SELECT date_trunc('week', first_seen)::date AS week_of, source, count(*)::int AS customers
FROM gop.customer_seen
GROUP BY 1, 2
ORDER BY week_of DESC, source
LIMIT 200
