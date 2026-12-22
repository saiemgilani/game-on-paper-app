# Maintaining Game on Paper

Start with the [setup guide](../README.md) and the [secrets inventory](secrets.md).
Use the guides below for current behavior. Dated reviews and [implementation plans](superpowers/plans/)
record decisions at a point in time. Their paths and helper names may have changed.

| Task | Start here | Check against |
| --- | --- | --- |
| Change a football game page | [Route loader](../astro/src/routes/game.ts) and [shared renderer](../astro/src/components/routes/GameRoute.astro) | [Design conventions](design-conventions.md) and [rendered table contracts](../astro/test/tableContracts.render.test.ts) |
| Reproduce a live-game issue | [Capture and replay](game-state-fixtures.md) and [processor snapshots](../python/tests/fixtures/live-states/README.md) | [Payload QA](qa-payload.md) and [web fixtures](../astro/test/fixtures/README.md) |
| Change a fitted metric | [Model registry](../CLAUDE.md#model-registry) | [Paper Index oracles](../python/tests/fixtures/README.md) and [game story fixtures](../python/tests/fixtures/game_story/README.md) |
| Review a preview | [Flag resolution](../astro/src/utils/features.ts) and [evidence definitions](../astro/src/utils/flagEvidence.ts) | [Walkthroughs](../astro/scripts/walkthroughs/README.md) and the [PR evidence workflow](../.github/workflows/pr-evidence.yml) |

## Follow a game request

Start at the URL for the league. Read the page's return branches before changing the loader. An upstream outage, an unknown game and a scheduled game have different responses and cache lifetimes.

| Layer | Football | Basketball |
| --- | --- | --- |
| Page entry | [College](../astro/src/pages/game/%5Bid%5D.astro) and [NFL](../astro/src/pages/nfl/game/%5Bid%5D.astro) pass a league to the same loader. | [NBA](../astro/src/pages/nba/game/%5Bid%5D.astro) uses a [league wrapper](../astro/src/routes/nba/game.ts) around the common loader. |
| Route decisions | [Game loader](../astro/src/routes/game.ts) selects pregame or processed data and handles redirects and cache policy. | [Basketball loader](../astro/src/routes/basketball/game.ts) chooses the ingested or processor path. [Cache decisions](../astro/src/routes/basketball/cache.ts) keep the shortest hold and preserve an earlier opt-out. |
| Data boundary | [Worker client](../astro/src/resources/python.ts) requests processed games. Trace the [Flask entry](../python/app.py), [football pipeline](../python/football_pipeline.py) and [play records](../python/football_records.py) for producer changes. | [Game reads](../astro/src/resources/nbaGames.ts) assemble table rows. The [adapter](../astro/src/resources/nbaGame.ts) maps those rows or a [processor payload](../python/nba_game.py) into the page model. The NBA names here cover all four leagues. |
| Presentation | [GameRoute](../astro/src/components/routes/GameRoute.astro) selects the view. [GamePage](../astro/src/components/game/GamePage.astro) owns the game panels. | Start at [NbaGameRoute](../astro/src/components/routes/NbaGameRoute.astro) for the NBA view. Check the other league entry points before assuming shared presentation. |

For a new SportsDataverse query, follow the [reader guide](../astro/src/resources/sdv/README.md). Keep retry, timeout, ingest-stamp and cached-response handling in the shared transport. Choose whether a failed read should fail the page or suppress an optional panel. Validate the fields used for joins and rendering on captured data. Test an empty response separately from a malformed success and an upstream failure.

### When a score looks stale

1. Compare the source, league, game ID, completion state and clock with a [captured game](game-state-fixtures.md). Check the response cache policy before investigating a chart.
2. For a live football game, inspect [shared copies](../astro/src/resources/liveCopy.ts) and how the loader handles stale data. For a settled final, the page reads its R2 copy before asking ESPN or the processor (`retrieveSettledGame` in the [processor client](../astro/src/resources/python.ts)); check that copy's key, then the older-copy fallback. The [cache generation](../python/CACHE_GENERATION) and deployed processor version serve different keys. Review compatibility before changing either.
3. For basketball, check the schedule and completeness of the ingested plays. Compare the two adapter inputs before changing the shared model. A successful fallback can still warrant a shorter hold.

## Contributing a change

- **Data or model.** Capture both sides of the boundary. Compare IDs, units, nullable fields and totals against the [fixture provenance](../astro/test/fixtures/README.md). When changing a producer, exercise the matching consumer and the [processor image check](../scripts/test-processor-image.sh).
- **Page or panel.** Follow the [flag owner guide](../astro/src/features/flags/README.md). For fixes to already-public behavior, keep the public path unflagged and verify each affected league. For other UI changes, including new panels and restyles, add the preview state and matching evidence together. Check anonymous, preview and applicable subscriber behavior, including caching. Cover desktop and mobile in both color schemes using the [visual checklist](../CLAUDE.md#visual-verification--required-for-any-ui-change).
- **Shared code.** From `astro/`, run `npm run deps:why -- src/resources/sdv.ts` with the path you plan to change. Check explicit entry points and generated consumers separately. Keep type-only imports out of the runtime graph.
- **Pull request.** Include the routes to exercise on a single `Evidence routes:` line and describe the interactions in the walkthrough. Check the screenshots, videos and Lighthouse results against the latest commit. See [PR evidence](../CLAUDE.md#pr-evidence--required-on-every-pr-posted-automatically) for the workflow and exceptions.

## Local verification

Run these commands from their respective directories. Use the Node version range in
[package.json](../astro/package.json) and the locked Python environment. On Windows,
use the [PowerShell setup](../README.md#web) to put Git Bash first on PATH.
The [web checks](../README.md#web) list the individual stages. Use Linux or WSL
for the [processor](../README.md#processor) because telemetry tests use Linux facilities.

| Directory | Install | Verify |
| --- | --- | --- |
| `astro/` | `npm ci` | `npm run verify` |
| `python/` | Install `uv`. The script syncs the lock. | [`bash scripts/verify.sh`](../python/scripts/verify.sh) runs Ruff, ty and pytest. |

For a component removal, run `npm test -- componentImports tableContracts` from `astro/`.
The [import check](../astro/test/componentImports.test.ts) looks for relative runtime imports of
Astro and Svelte files in `src/components/` and `src/features/`. It cannot prove that an
importer is reachable from a page. Check for indirect use, such as Markdown layouts or
glob imports, before deleting a file. Keep assertions on the actual rendered output.

### Windows and cross-feature diagnostics

From PowerShell, run `./python/scripts/verify.ps1 -Distribution Ubuntu` with uv installed in that distribution.
The wrapper runs the same Linux checks in a separate environment per worktree. Native Windows does not provide
the file locking and host statistics used by the telemetry tests.

From `astro/`, run `node scripts/module-graph.mjs --all` to include Astro, Svelte, JavaScript and literal
dynamic imports in an advisory cycle report. A lazy edge need not form a startup cycle. Keep the default
`npm run check:cycles` gate for static TypeScript imports.

For degraded football responses, group the existing error log by `context.league`, `source` (live or settled)
and `processor`. The context is serialized JSON. `ageMs` measures the live payload's age at service.
`retrySeconds` is the next refresh interval. Settled fallbacks identify the previous generation by key.
Compare these rows with the request counts for the same game state and time range.
