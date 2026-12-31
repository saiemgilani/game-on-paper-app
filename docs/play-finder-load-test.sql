-- Play Finder's two statements as the API sends them, explained (docs/play-finder-load-test.md). Read only: one transaction,
-- 10 seconds a statement, one team season. Never run it with statement_timeout off.
--
--   psql -d sportsdataverse -v pbp=cfb.pbp -v schedule=cfb.schedule -v season=2025 -v team=61 -f play-finder-load-test.sql
--   psql -d sportsdataverse -v pbp=nfl.espn_pbp -v schedule=nfl.espn_schedule -v season=2025 -v team=9 -f play-finder-load-test.sql
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL statement_timeout = '10s';

\echo '1. the games of the team season'
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM :schedule t
WHERE t."season" = :season AND (t."home_id" = :team OR t."away_id" = :team) AND t."completed" = true
ORDER BY t."start_date" ASC NULLS LAST, t."game_id" ASC LIMIT 26;

SELECT '{' || string_agg(g."game_id"::text, ',') || '}' AS ids, '{' || string_agg(g."season"::text, ',') || '}' AS seasons, count(*) AS games
FROM (SELECT t."game_id", t."season" FROM :schedule t
      WHERE t."season" = :season AND (t."home_id" = :team OR t."away_id" = :team) AND t."completed" = true
      ORDER BY t."start_date" ASC NULLS LAST, t."game_id" ASC LIMIT 25) g
\gset
\echo :games 'games'

\echo '2. their plays'
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM (SELECT t."game_play_number" AS "number", CAST(t."id" AS text) AS "id", CAST(t."drive.id" AS text) AS "drive_id",
    t."period.number" AS "period", t."clock.displayValue" AS "clock", t."type.text" AS "type", t."text" AS "text",
    CAST(t."start.pos_team.id" AS text) AS "offense_team_id", CAST(t."start.def_pos_team.id" AS text) AS "defense_team_id",
    t."start.down" AS "down", t."start.distance" AS "distance", t."start.yardsToEndzone" AS "yards_to_endzone", t."statYardage" AS
    "yards_gained", t."homeScore" AS "home_score", t."awayScore" AS "away_score", t."scoringPlay" AS "scoring_play", t."pass" AS
    "is_pass", t."rush" AS "is_rush", t."is_turnover" AS "is_turnover", t."isPenalty" AS "is_penalty", t."garbage_time" = 1 AS
    "garbage_time", CAST(t."passer_player_id" AS text) AS "passer_id", t."passer_player_name" AS "passer_name",
    CAST(t."rusher_player_id" AS text) AS "rusher_id", t."rusher_player_name" AS "rusher_name", CAST(t."receiver_player_id" AS
    text) AS "receiver_id", t."receiver_player_name" AS "receiver_name", t."EP_start" AS "ep_before", t."EP_end" AS "ep_after",
    t."EPA" AS "epa", t."wp_before" AS "wp_before", t."wp_after" AS "wp_after", t."wpa" AS "wpa", t."home_wp_after" AS
    "home_wp_after", t."cp" AS "completion_probability", t."cpoe" AS "cpoe", t."xpass" AS "pass_probability",
    t."fourth_down_recommendation" AS "fourth_down_recommendation", t."go_wp" AS "go_wp", t."fg_wp" AS "field_goal_wp",
    t."punt_wp" AS "punt_wp",
    CAST(t."game_id" AS text) AS "__p", t."season" AS "__s", row_number() OVER (PARTITION BY t."game_id", t."season" ORDER BY
    t."game_play_number", t."id") AS "__n"
  FROM :pbp t
  WHERE t."game_id" = ANY(CAST(:'ids' AS bigint[])) AND t."season" = ANY(CAST(:'seasons' AS bigint[]))) x
WHERE "__n" <= 301 ORDER BY "__p", "__s", "__n";
ROLLBACK;
