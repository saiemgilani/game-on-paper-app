# Game on Paper maintainability review

For current request paths and verification commands, see the [maintainer guide](README.md).
The findings and measurements below describe the original checkout.

16 December 2026 · Base `10984f7fc` · Paths starting with `src/` are under `astro/`.

**Keep the Worker and processor split. Prioritize the contracts between them.**
The app already has useful boundaries for page rendering, data loading and
statistical computation. The initial review found two gaps in those boundaries. The type check
reported hundreds of errors and the deployed processor could use a different
library revision than CI. This branch addresses both. The next priority is
[distinguishing malformed data from empty results](#3-distinguish-missing-data-from-malformed-data).

## Where the app earns its complexity

| Reader task | Follow the request | What to preserve |
| --- | --- | --- |
| Follow a live football game | [Page](../astro/src/pages/game/%5Bid%5D.astro) → [loader](../astro/src/routes/game.ts) → [processor client](../astro/src/resources/python.ts) → [Flask](../python/app.py) | The page owns redirects before streaming. The loader separates pregame, incomplete data and playable games. A shared live copy limits duplicate computation and bounds staleness. |
| Explain a result or compare seasons | [Best Games reads](../astro/src/resources/footballBestGames.ts) → [shared board logic](../astro/src/utils/bestGames.ts) | The league adapter joins the correct ESPN schedule with excitement data. Strict reads and an overall deadline let the caller distinguish an outage from an empty season. |
| Explore a basketball game | [NBA adapter](../astro/src/routes/nba/game.ts) → [shared game loader](../astro/src/routes/basketball/game.ts) → [league configuration](../astro/src/basketball/config.ts) | A sanity check protects the Data API path. The fallback preserves availability and source identity. Keep league-specific court, season and period rules explicit. |

Football is the public baseline. NBA, WNBA, MBB and WBB are preview namespaces
at the reviewed revision. The value assessment here comes from source paths,
fixture-backed renders and tests. It does not measure production adoption or
latency. For a promotion decision, compare successful game renders, unavailable
responses and fallback use **by league and game state**. A high fallback rate
during live play has a different interpretation from one on settled games.

## Findings in recommended order

### 1. Test the processor that will ship

The old build used the requested SHA as a cache key and independently resolved
upstream main. The new [pin helper](../python/tools/processor_pin.py) checks
the requested commit against the lock and installed distribution metadata.
Local builds default to the lock. Since 23 December the PR image check, like
the deploy, uses upstream main. Deployments take one snapshot of
upstream main or use the requested SHA. Only the container's copy of the
project is changed to select an alternate revision.

[The image check](../scripts/test-processor-image.sh) runs the whole
pytest suite in the image without networking.
The [deploy workflow](../.github/workflows/deploy.yml) publishes the same
local image ID after the checks pass. The host uses the registry digest,
including on a repeat dispatch for the same app SHA. The existing processor
cache version still incorporates the installed library SHA. Base image tags
and transitive dependencies of alternate revisions can still change between
builds. Keep the registry digest when investigating a deployment.

### 2. Restore useful type feedback

The original review branch had 515 errors, 254 of them on the admin page.
[Dashboard wiring](../astro/src/admin/dashboard.ts) now owns navigation and
refresh. [API schemas](../astro/src/admin/api.ts) validate the fields each
tab reads before updating the view. A failed refresh leaves the last good
table in place with a warning. Keep business rules and formatting in small
modules such as [adminQa](../astro/src/utils/adminQa.ts).

The other fixes narrow DOM controls and optional feed fields, use typed
fixture rows and provide [Worker context](../astro/test/helpers/renderLocals.ts)
for component renders. The helper drains nested background tasks after each
test and fails on rejection. Tests remain in the strict project. [CI](../.github/workflows/test.yml)
runs Astro diagnostics and the module graph before Vitest.

### 3. Distinguish missing data from malformed data

[resources/sdv.ts](../astro/src/resources/sdv.ts) has 2,693 lines and 84
direct TypeScript importers. It holds row declarations, retries, version pins,
cache policy, prediction math and sitemap batching. A concrete failure path
is more instructive than the size alone.

* `requestSDV` rejects a malformed success body for caching but still returns
  the parsed value. `retrieveRowsFrom<T>` checks the array envelope in strict
  mode and trusts each row through a cast.
* `retrievePercentiles` calls `requestSDV` directly. A 200 with a missing
  `data` array becomes an empty list and can trigger a previous-season lookup.
  A genuine upstream error takes the catch path instead. This is a reachable
  code path, with no claim that a live response triggered it.

Extract a table-response decoder beside the transport. Give callers a
discriminated result for rows, valid emptiness, invalid payload and upstream
failure. Only valid emptiness should advance the percentile season. Keep the
bare player-identity response on its own decoder. Replace the nine positional
transport arguments with named options when migrating the first caller. Preserve
version pins, retry deadlines and existing exports during migration.

Start with [the percentile tests](../astro/test/binionBox.test.ts). Replay
captured successful, empty and malformed responses, checking the queried seasons,
cache writes and displayed ladder origin. Obtain missing captures before changing
fallback behavior. Next move pure prediction math and sitemap batching into
separate modules, leaving the existing import path as a compatibility layer.

### 4. Reduce collisions between parallel feature branches

In the last 120 non-merge commits touching `astro/src` or `python` at the base,
79 touched `utils/features.ts`, 67 touched `utils/flagEvidence.ts`, 26 touched
`utils/plus.ts` and 23 touched `middleware.ts`. These are change counts, not
observed merge conflicts. The flag registry has 139 preview and 78 on entries.
The [manifest tests](../astro/test/flagEvidence.test.ts) already enforce preview
coverage. Preserve that check.

Group declarations by owner, starting with basketball. Compose lightweight
state maps using `as const satisfies Record<string, FeatureState>` and derive a
key union for internal calls. Validate strings at the admin boundary. Keep
evidence imports out of the request path because they pull in dashboard code.
Assert unique keys before composing maps, identical public and preview states,
and unchanged cache behavior for admin and subscriber views. Review old promoted
flags with the owners before retiring overrides or alternate paths.

### 5. Make ownership obvious in the file tree

* **Python.** [`_process_game`](https://github.com/saiemgilani/game-on-paper-app/blob/10984f7fcdd47a97b5d9db99e97e37dae6568078/python/app.py#L647) spans 395 lines with
  12 try blocks. It combines source selection, transformation, optional
  enrichments, telemetry and HTTP status mapping. Extract one pure enrichment
  at a time, starting with the drive and situational windows. Keep admission,
  retry headers and response construction in Flask. Compare captured payloads
  including missing optional sections and source provenance. The Dockerfile
  copies top-level `*.py` files, so moving logic into a new package would also
  require image and import checks.
* **TypeScript.** `utils/misc.ts` has 59 direct TypeScript importers at
  the initial review. It still mixes DOM polling, formatting, team colors and football
  status. Move a coherent group with its tests when that group next changes.
  Use direct imports for new code. Prefer the current small league adapters
  over another workspace package or an all-sport base class.
* **Libraries.** The Worker uses `@astrojs/cloudflare`. The dependency cleanup
  removed the unused Node adapter, `d3-scale-chromatic` and its type package.
  For future [Knip reviews](../README.md#web), check dynamic entry points and
  external consumers, then validate a clean install, Worker build and local
  preview. Keep the dependency boundaries around the imported shooting
  dashboards and their [provenance](../astro/src/nba/PROVENANCE.md).
* **Documentation and cleanup.** The README now covers the actual environment
  path, locked installs and platform requirements. The older working notes
  still point to a removed `components/game/classic/` tree. Follow
  [GameRoute](../astro/src/components/routes/GameRoute.astro) and the flag
  registry for the current render path. Check the remaining pregame flag use
  before deleting it. Keep the existing design guide and model registry as
  the source of visual rules and oracle provenance.

## Changes on this branch

* Consolidated two range implementations in the import-free season module.
  The CFB picker now reads the exported list directly. A regression test
  compares it with the published season group keys through the pinned build year.
* Moved processor errors into a leaf module. The client re-exports the same
  classes so older callers and the live copy code share `instanceof` identity.
  [Live-copy tests](../astro/test/liveSharedCopy.test.ts) exercise the stale
  limit with the captured CFB game 400869270 and a simulated store.
* Aligned `hexToRgb` with its existing missing-color handling, removed an
  unused type import and placed the color documentation on the correct function.
* Added [a dependency checker](../astro/scripts/module-graph.mjs) using the
  installed TypeScript parser. It reports importer counts and exits nonzero on
  a cycle. It follows static relative value imports and re-exports among
  `astro/src/**/*.ts` files. It excludes declarations, explicit type-only
  references, dynamic imports, templates and external packages. It runs locally and in CI.

## Verification

Run the [local checks](../README.md#local-checks) to repeat the assessment.
The change counts above use
`git log -120 --no-merges --format= --name-only 10984f7fc -- astro/src python`.

At the initial review the base graph had three back edges across 450 modules.
The base had 520 Astro errors. Breaking the cycles and fixing the first five
diagnostics left 515 errors. The follow-up incorporated main through
`b5fd6773d` and cleared the remaining diagnostics without excluding tests.

| Check | Local verification |
| --- | --- |
| Module graph | Zero back edges across 467 TypeScript modules. |
| Astro | Strict diagnostics and Cloudflare production build passed on Node 24.15.0. |
| Vitest | Full suite passed with six workers and Git Bash on PATH. |
| Admin | Chromium at 390 and 1440 pixels in both color schemes, with local authentication and intercepted API reads. Checked tab changes, failure and recovery. |
| Processor | Ubuntu under WSL with Python 3.14.4. The locked suite and pin checks passed on `9ee5e25ee`. The alternate revision `b9d83a16e` passed the captured NBA, football usage and Paper Index checks. |

The local processor checks exercised Linux virtual environments. The PR image
job exercises the Docker runtime. Publication and host promotion only run in
the deploy workflow.
