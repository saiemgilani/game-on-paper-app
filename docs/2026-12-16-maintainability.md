# Game on Paper maintainability review

16 December 2026 · Base `10984f7fc` · Paths starting with `src/` are under `astro/`.

**Keep the Worker and processor split. Prioritize the contracts between them.**
The app already has useful boundaries for page rendering, data loading and
statistical computation. The most expensive changes cross those boundaries
without a reliable type check or a guarantee that the processor being deployed
uses the library revision that passed tests.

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

[CI](../.github/workflows/test.yml) installs the committed lock. The
[Docker build](../python/Dockerfile) runs `uv lock --upgrade-package sportsdataverse`.
Its SHA argument invalidates the layer cache while resolution follows upstream
main. A change between test and build can therefore alter play processing or
payload shape. The [deploy workflow](../.github/workflows/deploy.yml) already
reads the installed SHA into the processor cache version. That protects cache
identity and provides a useful audit trail. It cannot establish test parity.

Resolve the intended revision once per deployment, build a candidate from that
revision, compare its recorded SHA with the requested one and run parity tests
against the candidate's resolved dependencies. Promote the tested image by digest.
Keep upstream dispatches for rapid updates. Exercise a deliberately different
requested and installed SHA in the workflow test and require the promotion step
to stop. Replay the existing CFB and NFL Paper Index oracles before promotion.
This costs an image test job but avoids coupling release confidence to upstream timing.

### 2. Restore useful type feedback

`astro/tsconfig.json` extends strict mode. The successful production build and
test workflow do not run `astro check`. The branch still reports **515 errors**.

| Location | Errors | Smallest useful intervention |
| --- | ---: | --- |
| [Admin page](../astro/src/pages/admin/index.astro) | 254 | Start at the client script near line 353. Move one tab at a time into typed modules like [adminFeedback](../astro/src/utils/adminFeedback.ts). Validate each API response as `unknown`, narrow DOM lookups and type the chart registry. Test an empty tab, a populated tab and a failed read. |
| Remaining application source | 47 | Triage DOM element types in `basketball/latestPoll.ts` and `utils/driveFilters.ts` together. Narrow the parsed event before reading `type` in `pages/api/client-log.ts`. |
| Tests | 213 | 35 first-line diagnostics explicitly mention `cfContext`. Supply a shared render-context factory with a real promise collector for `waitUntil`. Verify queued work settles, then migrate related tests together. Keep the production locals contract required. |
| Vitest configuration | 1 | Resolve the `test` property mismatch against the installed config types. The TypeScript include list also names the absent `../python/test.ts` twice. |

Run the full diagnostic command on base and head in the same environment.
Compare multiplicities by file, code and message so deleting an unrelated error
cannot hide a new one. Publish the full result while retiring existing errors.
Keep strict mode, test inclusion and existing gates intact. Make zero errors
required once the backlog is clear. The admin page alone represents 84% of
remaining application errors. Adding broad casts there would erase the main
benefit of the work.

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

* **Python.** [`_process_game`](../python/app.py#L647) spans 395 lines with
  12 try blocks. It combines source selection, transformation, optional
  enrichments, telemetry and HTTP status mapping. Extract one pure enrichment
  at a time, starting with the drive and situational windows. Keep admission,
  retry headers and response construction in Flask. Compare captured payloads
  including missing optional sections and source provenance. The Dockerfile
  copies top-level `*.py` files, so moving logic into a new package would also
  require image and import checks.
* **TypeScript.** `utils/misc.ts` has 59 direct TypeScript importers after
  this change. It still mixes DOM polling, formatting, team colors and football
  status. Move a coherent group with its tests when that group next changes.
  Use direct imports for new code. Prefer the current small league adapters
  over another workspace package or an all-sport base class.
* **Libraries.** `@astrojs/node` appears in the manifest and lockfile. The
  configured adapter and Worker entry use `@astrojs/cloudflare`. Check for
  out-of-tree users before removing the Node adapter in a dependency-only
  change. Validate a clean install, Worker build and local preview. Keep the
  current dependency boundaries around the imported shooting dashboards and
  their [provenance](../astro/src/nba/PROVENANCE.md).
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
  references, dynamic imports, templates and external packages. It is a local
  command, independent of CI.

## Verification

Run the [local checks](../README.md#local-checks) to repeat the assessment.
The change counts above use
`git log -120 --no-merges --format= --name-only 10984f7fc -- astro/src python`.

| Check | Result |
| --- | --- |
| Module graph | Base archive failed with three back edges across 450 modules. The branch passed with zero across 451. The removed paths ran through constants, misc and league, and through the processor client and live copy. |
| Vitest, Node 24.15.0, six workers | 609 files passed, 8,493 tests passed and 3 skipped. Git Bash on PATH fixed seven workflow-shell failures seen with the Windows WSL launcher. |
| Astro production build | Passed locally with the Cloudflare adapter. |
| Astro diagnostics | Failed on both revisions. 520 errors on base and 515 here. The only removed diagnostics were five TS2345 errors in `misc.ts`. No new diagnostics in the error comparison. |
| Processor | 574 passed with 46 warnings on Ubuntu 22.04 under WSL, Python 3.14.4 and locked SportsDataverse `9ee5e25ee`. Native Windows had one Linux host election failure (`fcntl` and `/proc`). |

No dependency, deployment, feature-state or model changes. No deployed-site
or browser validation. The next independent changes are the candidate-image
parity check and the first typed admin tab.
