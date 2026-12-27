# Feature flags

The request path loads the [registry](registry.ts) and [resolver](resolve.ts) through [utils/features.ts](../../utils/features.ts). Keep dashboard imports, sample routes, and evidence checks in the separate [manifest](../../utils/flagEvidence.ts). Each name belongs to one owner.

| Owner | States | Evidence |
| --- | --- | --- |
| Football and shared game tools | [football](states/football.ts) | [football](evidence/football.ts) |
| Basketball and its namespaces | [basketball](states/basketball.ts) | [basketball](evidence/basketball.ts) |
| Subscriptions and pricing | [subscriptions](states/subscriptions.ts) | [subscriptions](evidence/subscriptions.ts) |
| Site and infrastructure | [platform](states/platform.ts) | [platform](evidence/platform.ts) |

## Adding a flag

1. Put a short comment immediately above a quoted `'name': 'preview',` entry. The evidence email uses the first paragraph. The preview build and changelog read the same declarations, including on older branches.
2. Add a matching entry to that owner's evidence file. Reuse the [shared evidence helpers](evidence/shared.ts). Register new owners in both the registry and manifest. Duplicate keys fail at startup.
3. Use `FlagName` for known names and `isFlagName` at string boundaries. The middleware authenticates admins before applying overrides. Public callers still go through `isFeatureEnabled`. Plus and Pro checks follow state resolution. The registry does not grant access to a paid page.
4. From `astro/`, run `npm test -- flag adminGameTools proPanelsCache adminChangelog leanGameHtml`. When adding paid content, test both subscriber rendering and the anonymous cache path. Review the preview with the owners. Promotion needs separate approval. From `astro/`, `node scripts/promote-flags.mjs <flag> ...` makes a promotion's edits (the admin Flags tab's button runs it in a workflow). Remove the evidence entry on promotion and keep the fallback until its retirement is approved.

## Reviewing old flags

Run `node scripts/flag-audit.mjs > flags.json` from `astro/`. The report checks declaration counts, preview coverage, and conflicting resolver gates. It includes the first recorded addition, most recent state transition and flags in preview for at least 90 days. These dates come from locally available non-merge Git history. A shallow clone limits them and an uncommitted state may have no date. The 90-day marker is advisory.

Literal references can include comments or miss dynamic calls. The fallback list is a review queue. Verify each branch and its rollout history before removing anything. The resolver gate column covers per-flag gates only. Page-level entitlements and cache behavior are exercised by the middleware and rendering tests.

### Choosing a fallback to review

Run `node scripts/flag-audit.mjs --review` for a Markdown summary grouped by owner. The report highlights enabled flags mentioned in one or two source files without a per-flag resolver gate. The small file count bounds the first code search. A single file can still affect every page. The report also separates gated flags, old previews, unknown history and declaration errors. The default JSON and exit checks are unchanged.

The full-history audit of `b63308cae` on 19 December 2026 counted 78 enabled flags, 141 previews and no disabled flags. No preview met the 90-day marker. Fourteen enabled flags met the one-or-two-file filter. Rerun the report after registry changes.

| Review order | What to verify before any retirement |
| --- | --- |
| 1. `game-links` | [GameHeader](../../components/game/GameHeader.astro) passes the switch to both title layouts and checks season and week separately. Compare team links and back navigation for a scheduled and a finished game, including a missing week. Preserve the missing-week guard. |
| 2. `game-page-v2` | [PreGamePage](../../components/game/PreGamePage.astro) bundles essentials, players to watch and recent form. Compare a sparse pregame and a populated matchup before removing the admin rollback option. |
| Keep separate | [Season team reads](../../routes/seasonTeam.ts) and [rendering](../../components/routes/SeasonTeamRoute.astro) both use `five-factors` and `team-splits`. Review query cost and conditional requests with the markup. The enabled `wnba-current-impact` still has a Plus gate. |

Before proposing a removal, search the flag name in source, tests and scripts, including the admin override and evidence paths. Verify the public, preview, override-off and applicable subscriber views. Record the rollback plan and obtain approval before changing visibility or removing a fallback.

### Evidence handoff and release checks

When a successful deployment overlaps a measurement, its gate queues a replacement even if no flag file changed. Full runs keep the newest pending job. Partial dispatches have their own queue so they cannot displace full measurements. Deploy reruns refresh all cards, ordered by completion time. A superseded measurement leaves the published cards untouched. Check the publish step for the actual SHA and method before relying on the evidence. A local build grades CLS only. The nightly run still covers every preview.

The Flags tab at `/admin/flags` shows the last full production build next to the running build. A recent index write can be a partial refresh. Compare both build identifiers, including the deployment run suffix. A retained or stale measurement keeps recorded votes visible but does not show the ready-to-promote heading. The banner checks the running registry and served routes. It does not replace the independent publication check or change the voting rules.

Run `node scripts/evidence-health.mjs` with authenticated GitHub CLI access to check the publication summary without writing to GitHub. Every measurement job checks the published branch again at the end, including superseded runs. Only a full production write advances `lastFullProduction`. Local and partial writes preserve the previous measurement time. Older indexes use the oldest card date and report the build as unverified. A superseded run with recent evidence warns while the replacement runs. A missing or invalid timestamp, or a measurement older than the 48-hour E10 window, fails the age check. Inspect the replacement queue and dispatch a full run on main if needed. Continue to verify the live app version and manifests before promotion.

Open `review.json` in the Actions artifact to triage by registry owner, gate, dependency or shared route. It covers the measured selection only. Review changed manifests and failed routes on each deployment, and recheck remaining items on the daily run. The queue cannot approve a gate. The basketball live strip uses the current NBA schedule and retains a final as a negative control. No live game means incomplete evidence. The admin login never proves owner access.

With the normal SDV credential in the environment, run these read-only commands from `astro/`:

- `node scripts/flag-evidence.mjs --no-browser --out ../evidence-data` checks the manifest's table freshness and exact projections. Choose an expendable output directory, which the command replaces. The browser checks remain incomplete.
- `node scripts/check-release-data.mjs` compares the combined player endpoint to the identity, season, game and split responses for both leagues. It also checks the four basketball search indexes and an NFL control. Any missing prerequisite exits nonzero. Run before adopting either endpoint, independent of the current site's CI.

The CFB Luck preview retries only an unknown Luck column error against the same bounded season. Keep the projection check blocking until the schema deploys. Remove the compatibility read when both 2004 and 2025 pass E1 and rendered ranks match the captured release. For NFL team and special-teams panels, verify the historical loads and schema deploy. For CFB WAR and NFL props, verify the first load and exact player or game filters. A 404 does not identify the missing upstream stage. Never fill an unavailable panel with zeroes.
