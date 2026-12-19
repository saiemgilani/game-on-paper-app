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
