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
4. From `astro/`, run `npm test -- flag adminGameTools proPanelsCache adminChangelog leanGameHtml`. When adding paid content, test both subscriber rendering and the anonymous cache path. Review the preview with the owners. Promotion needs separate approval. Remove the evidence entry on promotion and keep the fallback until its retirement is approved.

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
