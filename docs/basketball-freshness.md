# Basketball producer freshness

Run `node scripts/check-basketball-freshness.mjs` from `astro/` with the read-only `SDV_AUTH_TOKEN` in your environment. The script writes one JSON line per league and season for the evidence job's expected season and the preceding season. It leaves E1 thresholds, grades and flag states unchanged.

Use `sources` for HTTP status, returned row count and the table-wide UTC ingestion timestamp from SDV metadata. The type 2 query requests only the earliest completed regular season game. A recent ingestion can refresh older seasons, so compare the season rows against `firstCompleted`.

- **Present** means regular season rows exist or the postseason feeds cover the eligible finals. This checks availability only. It cannot establish that every individual stat is current.
- **Missing** means play has started and a producer lacks coverage. For the postseason, inspect `missing` to identify the affected tables.
- **Waiting** means no eligible game has finished. A successful empty schedule has `scheduled: 0`. Future games have a `firstScheduled` date.
- **Unavailable** means a required read failed validation, the schedule disagrees with completed producer games, or the prior control has no eligible final. Check `sources` before contacting a producer.

Exit 0 covers present or waiting feeds. Exit 1 signals a producer gap. Exit 2 takes precedence for unavailable data, missing credentials or missing ingestion timestamps.

## Producer triage on 2026-12-22 UTC

MBB and WBB both recorded their first completed 2027 regular season games on 2026-11-01.

| Producer | Last ingest UTC | 2027 rows | 2026 rows | Follow-up |
| --- | --- | ---: | ---: | --- |
| `wbb.ncaa_rapm` | 2026-10-12 | 0 | 4,596 | Check the season rollover and RAPM publication first. Impact, leaderboards and college scatter depend on it. |
| `mbb.coach_seasons` | 2026-12-13 | 0 | 363 | Verify the coach season job includes 2027. |
| `wbb.coach_seasons` | 2026-12-13 | 0 | 358 | Verify the coach season job includes 2027. |
| `mbb.ncaa_rapm` | 2026-12-22 | 5,141 | 4,974 | Healthy comparison. |

Only completed type 3 games count toward playoff coverage. College schedules must also identify NCAA tournament 22. Other postseason events and future bracket placeholders cannot establish a gap. Each NCAA final needs both team run IDs. Each NBA final needs a series ID. Each matched ID needs both team and player rows.

| Postseason feeds | Ingest UTC (games / teams / players) | 2027 schedule | 2026 first final and coverage |
| --- | --- | --- | --- |
| `wbb.tournament_run_*` | 2026-12-21 / 2026-11-26 / 2026-11-26 | Starts 2027-03-17, no finals | 2026-03-18, 67/67 |
| `mbb.tournament_run_*` | 2026-12-21 / 2026-11-26 / 2026-11-26 | Starts 2027-03-16, no finals | 2026-03-17, 67/67 |
| `nba.playoff_series_*` | 2026-12-15 / 2026-12-15 / 2026-12-15 | HTTP 200, no games listed | 2026-04-18, 85/85 |

Recheck each postseason feed after its first eligible final. Confirm the regular season gaps clear after the producers publish and rerun the existing evidence checks before any release decision.

## Evidence and producer handoff

The nightly `bball-series` check uses the same postseason reader for both seasons and all four leagues. Verify both sides, game counts, distinct players and the sum of player points against each team box. A points mismatch warrants investigation, including possible team-only scoring. For example, the December 22 check found 130 player points versus 132 team points for UCLA's 2026 NCAA run. Game 401856496 has a team-only basket at 1:28 in the first half. The check counts explicit unassigned team makes from the matching game. Unexplained deficits still fail. The comparison cannot detect every omitted scoreless player. Before the first eligible final a waiting season is a warning. Afterward, missing games, teams or player coverage fails the check. A missing ingestion stamp or incomplete page fails even if a sample row exists. The previous season is the control.

For WNBA, test the player identity and the season and game projections independently. On December 22, 2026 the 2025 archetype was available for Arike Ogunbowale (1629481). The full WNBA response for game 1022600040 (ESPN 401856929) returned 147 possessions with four went and two held choices. Its projected request still returned HTTP 400. After the API schema update, verify flagged choices and clock values on the page as well.

The December 22 local WBB league RAPM candidate for 2027 covered 4,605 players with 80.87% usable possessions and a team correlation of 0.9703 across 352 teams. These are build diagnostics only. Check the published season asset and matching Data API player IDs, possession counts and estimates before approving impact, leaderboards or scatter. Keep the within-team product separate.

For coach feeds, retain the previous season label until the postseason build meets the producer's 95% coverage gate. For the Latest strip, use an in-progress game and the approved preview. Match the five most recent plays and the next 30-second poll to the feed. Verify an empty response, a suspended game and the first final, including removal of the strip and termination of polling. Captured processor tests cover transitions but cannot sign off the live window.
