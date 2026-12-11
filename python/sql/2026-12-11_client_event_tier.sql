-- The plan a feature event was counted under (free, plus, analyst, pro, program, agency), in its own column so a
-- query groups by it without LIKE 'feature:%'. Feature rows keep type = 'feature:<tier>' as well, so a reader of
-- that form keeps working; other rows (web_vital, js_error) leave tier null. Owner decision 2026-12-11.
-- Applied by hand on sdv-pg (the gop schema has no migration runner):
--   sudo -u sdv psql -d sportsdataverse -f <this file>
-- Not a deploy gate: telemetry.py probes the live column set per connection and inserts only the columns that
-- exist, so rows keep flowing before this runs. The grants are table-level, so gop_writer and gop_reader need
-- nothing new.
-- Rollback: revert the code first, then DROP COLUMN tier (a process that still names it loses one batch
-- before its connection re-probes).

SET lock_timeout = '5s';

ALTER TABLE gop.client_event ADD COLUMN IF NOT EXISTS tier text;

-- Rows written before the column (from #778 on); safe to run again.
UPDATE gop.client_event SET tier = split_part(type, ':', 2) WHERE type LIKE 'feature:%' AND tier IS NULL;
