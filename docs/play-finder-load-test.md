# Play Finder load test

Play Finder (`/pro/plays`, flag `play-finder`, in preview) searches the plays of one team's season. Run this before the flag is
turned on. The hosted test remains outstanding. The numbers under *Cost* come from the API's own planner.

## Offline rehearsal

From `astro/`, run `node node_modules/vitest/vitest.mjs run test/playFinderLoad.synthetic.test.ts`. The test replaces
fetch and the GraphQL transport in memory. It exercises the load script's queue and the page's decoder and filters with
invented CFB and NFL seasons. For each league, ten distinct teams run at each concurrency of 1, 5 and 10. Each answer
contains 16 games of 180 plays, with exactly 1,440 matching passes. Separate cases check the 25 × 300 boundary,
oversized lists even when pagination says they are complete, and malformed answers followed by a good result.

These checks do not measure the hosted API, database, cache or Worker. Keep the hosted timing and capacity checks
open until an isolated, authorized environment can reproduce them.

## The query

The page sends one fixed GraphQL document, `PLAY_FINDER_DOCUMENT` in `astro/src/features/playFinder/data.ts`: a league, a season and
a team, at most 25 games of 300 plays. Down, distance, player and every other filter run in the Worker on the plays that came back,
so no choice on the page makes the query larger. An answer longer than the caps is an error, never a short list.

The API runs it as two statements:

1. The team's finished games of the season, from `cfb.schedule` or `nfl.espn_schedule`.
2. Those games' plays, by `game_id` and `season`, from `cfb.pbp` or `nfl.espn_pbp`. Both tables are split by season and have a
   `game_id` index.

## Cost

| | One search | The API's cap |
| --- | --- | --- |
| Rows, as priced | 7,525 | 20,000 |
| Values, as priced | 172,801 | 250,000 |
| Statements | 2 | 25 |
| Quota | 8 calls | the key's own |

A real season is 12 to 21 games, about 2,000 to 4,000 plays. The site keeps the answer for 6 hours (7 days for a past season), or
until the tables are loaded again, so a second reader or a second filter asks nothing. One reader can start 30 searches a minute at
most (`FINDER_RATE`, shared with the other finders).

## Run it

Pick a time with no games on and no nightly load. Watch the database host's CPU while step 2 runs, and stop at 80%.

**1. The plans**, on the database host, as a role that can read the tables. Read only, 10 seconds a statement:

```bash
psql -d sportsdataverse -v pbp=cfb.pbp -v schedule=cfb.schedule -v season=2025 -v team=61 -f docs/play-finder-load-test.sql
psql -d sportsdataverse -v pbp=nfl.espn_pbp -v schedule=nfl.espn_schedule -v season=2025 -v team=9 -f docs/play-finder-load-test.sql
```

Passes when, in both leagues:

- the plays come from an index scan (or a bitmap scan) on `game_id`, in the one season's partition, with no `Seq Scan` on a plays table;
- the plays statement takes under 1 second on its second run, and under 3 on its first;
- the sort stays in memory (`Sort Method: quicksort`, no `Disk:`).

**2. The API**, from any machine with the key. 30 requests at most a run, a different team each time, 1 then 5 then 10 at once. It
stops at the first level that fails and exits 1:

```bash
cd astro
SDV_AUTH_TOKEN=... node scripts/play-finder-load.mjs --league cfb --season 2025
SDV_AUTH_TOKEN=... node scripts/play-finder-load.mjs --league nfl --season 2025
```

Passes when every answer is whole (status 200, no `errors`, nothing past the caps) and the 95th percentile is at most 2 seconds one at
a time, and 5 seconds at 5 and at 10 at once. Each run costs 240 calls of the key's quota.

**If it fails:** leave the flag in preview. A `Seq Scan` means the `game_id` index is missing on that partition. Slow answers at 10 at
once with good plans mean the API is the limit: lower the page's own rate limit before raising anything on the API.

## What it can't search, and what the API needs first

A search across the league, by player alone, or over several seasons needs a query the API does not have. Asked through today's
routes it would read a whole season of plays, or more, each time. The API would have to add:

1. A play search of its own that requires a season and at least one of a team, a player or a game, and takes the filters (down,
   distance, field position, score, type, result, EPA and win probability ranges), sorted and paged by the database.
2. Indexes for it on `cfb.pbp` and `nfl.espn_pbp`, in each season's partition: the offense and the defense team, and the passer,
   rusher and receiver ids. `nfl.espn_pbp` has none of the player ones, and neither table has the team ones.
3. Its own caps: 100 plays a page, a page limit, a 5 second statement limit, and no total count past a fixed number of rows.

Test it with this same method before the page uses it.
