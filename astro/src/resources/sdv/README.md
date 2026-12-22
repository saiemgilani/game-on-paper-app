# Reading SportsDataverse data

Keep existing route imports on [resources/sdv.ts](../sdv.ts). It re-exports the public helpers and still owns the domain queries that have not moved. Modules in this directory import each other directly.

| Module | Responsibility |
| --- | --- |
| [transport.ts](transport.ts) | Builds the URL and cache key, resolves ingest stamps, handles timeouts and retries, validates live and cached responses and applies the caller's error policy. |
| [response.ts](response.ts) | Checks the table envelope and object rows, runs optional table checks and decodes bare player identities separately. |
| [percentiles.ts](percentiles.ts) | Chooses the reference season, checks ladder rows and reads team-season bands. |
| [predictions.ts](predictions.ts) | Computes point margins, win probabilities, pace and totals from supplied inputs. |
| [seasonSummaries.ts](seasonSummaries.ts) | Team and player queries, requested-season checks and leader ordering. Row declarations stay in [summaries.ts](summaries.ts). |
| [rankings.ts](rankings.ts) | Joins board inputs and ranks fourth downs, position defense and NFL drive efficiency. Ties receive their average rank. |
| [playerSitemap.ts](playerSitemap.ts) | Shares in-flight sitemap reads, splits full ranges and limits the number of requests. |

## Choosing a reader

Use `readTable` when a caller needs to decide what an empty answer means. Pass the source, query, TTL, and any deadline, version pin or table check as named options. All four outcomes are explicit.

| Result | Meaning | Percentile behavior |
| --- | --- | --- |
| `rows` | All rows passed the checks. The original body retains any extra route metadata. | Use the returned ladder and label it with its own season. |
| `empty` | A valid table contains no rows. | A single-season request may try the previous season down to the lookback floor. |
| `invalid` | JSON parsing, envelope validation or a table check failed. | Stop and render values without percentile colors or a ladder caption. |
| `failure` | The service returned an HTTP error, the request timed out, or a dependency failed. | Stop without querying earlier seasons. |

`requestTable` preserves the convenience policy for existing readers. Its default maps failed reads to empty rows. With `strict: true`, it throws. Invalid payloads become an `SDVRequestError` with status 502. A timeout maps to 504. The player reader requires an ESPN ID and an array of integer seasons. It maps a real 404 to null. The QA reader reports a successful empty table as unpublished. An HTTP error, including an unknown-table 404, means QA is unavailable.

The generic row type describes what a caller expects. Runtime checks require a data array of objects. For fields that drive control flow, provide `checkTable` before caching. A nonempty game ladder must have each point from 0.01 to 0.99 exactly once for the requested season, with finite GEI and EPA per play. Trends request a single point across seasons, so they require unique seasons instead. Both reject pagination and inconsistent row counts. QA checks the season, game ID, verdict, counts and rule list before the admin page can render them. Optional metrics still vary by league and season.

## Cache and verification

A valid empty table is cacheable. Invalid payloads never populate KV or the in-memory copy. When an older cached response fails validation, the reader drops its in-memory copy and tries the same query live. A validated response can then replace the KV entry. Failed pinned reads clear the render's stamp. A live read that cannot confirm its stamp can serve valid rows for that render, but cannot cache them under that stamp. The existing short-lived negative cache applies only to recognized missing rows and empty player cohorts.

Run the focused tests from `astro/` with `npm test -- sdv cfbParityBoards nflParityBoards binionBox payloadMemo playerReadTimeout playerSitemap predictedMargin`. See the [response captures](../../../test/fixtures/sdv/README.md) for provenance and replay cases.

## Season team pages

The season team route uses strict queries for its team, league and three leader tables. Only a valid empty table represents an empty result. When a request fails or the returned identity or season is wrong, the page retains its other panels and disables response caching. Leader queries use the options form after the team ID. Legacy leaderboard calls retain their positional arguments and empty-array fallback. Neither reader substitutes an earlier season. The legacy lookback parameter is accepted for call compatibility.

Run `npm test -- seasonSummaryIntegrity leagueResources projectedScheduleCache playerStatNulls` from `astro/` to exercise transport, route caching and rendering together.

Player leaderboards and search reads live in `playerBoards.ts`. Football team game panels and the shared player pass-play lookup live in `teamPanels.ts`. Both use the same transport, cache stamps and strict read paths. Continue importing the named readers from `resources/sdv.ts` in routes.
