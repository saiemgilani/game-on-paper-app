# Feature modules

Start at the league page in `src/pages/` to find the route for a URL. It calls the feature's `route.ts` to prepare the view, handles the response and renders the feature's Astro component. Import the module you need directly so the cache key builder can read Game Finder filter names without loading a renderer or a data client.

| Feature | Inputs and transforms | Data and routing | Regression tests |
| --- | --- | --- | --- |
| Game Finder, all six leagues | [filters](gameFinder/filters.ts) | [queries](gameFinder/data.ts), [route](gameFinder/route.ts) | [gameFinder](../../test/gameFinder.test.ts) |
| Season Finder and Team Season Finder, football | [filters](seasonFinder/filters.ts) | [queries](seasonFinder/data.ts), [route](seasonFinder/route.ts), [question box](seasonFinder/ask.ts), [written answer](seasonFinder/answer.ts), [AI reading](seasonFinder/read.ts), [CSV](seasonFinder/csv.ts) | [seasonFinder](../../test/seasonFinder.test.ts) |
| NBA and WNBA standings | [types](playoffPicture/basketball/types.ts), [standings](playoffPicture/basketball/standings.ts) | [queries](playoffPicture/basketball/data.ts), [route](playoffPicture/basketball/route.ts) | [playoffPicture](../../test/playoffPicture.test.ts) |
| NFL playoff picture | [types](playoffPicture/nfl/types.ts), [standings](playoffPicture/nfl/standings.ts) | [queries](playoffPicture/nfl/data.ts), [route](playoffPicture/nfl/route.ts) | [nflPlayoffPicture](../../test/nflPlayoffPicture.test.ts) |
| Hockey (NHL), five pages | [filters](hockey/filters.ts), [csv](hockey/csv.ts) | [release files](hockey/data.ts), [route](hockey/route.ts) | [data](../../test/hockey/data.test.ts), [pages](../../test/hockey/pages.render.test.ts) |

Keep filters and standings calculations independent of page state, network calls and data adapters. Keep queries, timeout handling and source selection in `data.ts`. The route owns view selection and cache policy. Shared code belongs at the lowest common level. For example, the two playoff features share [snapshot expiry](playoffPicture/snapshotTTL.ts) while each league retains its own query limits and seeding rules.

Keep captured responses and render tests in `astro/test` where the evidence runner discovers them. From `astro/`, run `npm test -- gameFinder seasonFinder playoffPicture nbaCup adminGameTools` after changing these modules.
