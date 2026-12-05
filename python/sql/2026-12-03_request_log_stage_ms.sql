-- Per-stage timings of a /process render ride on its request row (telemetry.stage()
-- -> request_log.stage_ms), so production stage shares replace the dev-box profile
-- (ClaudeCowork ACC-2026-0122, experiment E5). Applied manually on the droplet (the
-- gop schema has no migration runner); kept here as the documented DDL. Owner: sdv.
-- Apply as:  sudo -u sdv psql -d sportsdataverse -f <this file>, then restart the
-- python service: a healthy connection never re-probes its columns.
--
-- Keys are stage names, values wall ms: espn_fetch, roster_fetch, pipeline,
-- drive_summary, situational, span_boxes, non_garbage, paper_index, game_story,
-- span_summaries, qa, serialize (football); espn_fetch, parse, process, payload,
-- serialize (basketball). A named non-ESPN ?source= records source_dispatch (fetch and
-- processing in one call) in place of the fetch and processing stages. A failed render
-- carries the stages it reached.

ALTER TABLE gop.request_log ADD COLUMN IF NOT EXISTS stage_ms jsonb;

-- Not a deploy gate: telemetry.py probes the live column set per connection and
-- inserts only the columns that exist, so rows keep flowing before this runs and
-- pick stage_ms up on the next reconnect after.
--
-- Read it as, e.g. (last 7 days, each stage's share of the instrumented stage time,
-- not of total request time):
--   SELECT k, round(sum(v::numeric)/1000) s, round(100*sum(v::numeric)/sum(sum(v::numeric)) OVER (), 1) pct
--   FROM gop.request_log, jsonb_each_text(stage_ms) e(k, v)
--   WHERE ts > now() - interval '7 days' AND stage_ms IS NOT NULL GROUP BY k ORDER BY s DESC;
