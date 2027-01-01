# Feature flags

The request path loads the [registry](registry.ts) and [resolver](resolve.ts) through [utils/features.ts](../../utils/features.ts). Keep dashboard imports, sample routes, and evidence checks in the separate [manifest](../../utils/flagEvidence.ts). Each name belongs to one owner.

| Owner | States | Evidence |
| --- | --- | --- |
| Football and shared game tools | [football](states/football.ts) | [football](evidence/football.ts) |
| Basketball and its namespaces | [basketball](states/basketball.ts) | [basketball](evidence/basketball.ts) |
| Subscriptions and pricing | [subscriptions](states/subscriptions.ts) | [subscriptions](evidence/subscriptions.ts) |
| Hockey | [hockey](states/hockey.ts) | [hockey](evidence/hockey.ts) |
| Site and infrastructure | [platform](states/platform.ts) | [platform](evidence/platform.ts) |

## Adding a flag

1. Put a short comment immediately above a quoted `'name': 'preview',` entry. The evidence email uses the first paragraph. The preview build and changelog read the same declarations, including on older branches.
2. Assign the name to a category in [lifecycle.ts](lifecycle.ts). Add a matching entry to that owner's evidence file. Reuse the [shared evidence helpers](evidence/shared.ts). Register new owners in both the registry and manifest. Duplicate keys fail at startup.
3. Use `FlagName` for known names and `isFlagName` at string boundaries. The middleware authenticates admins before applying overrides. Public callers still go through `isFeatureEnabled`. Plus and Pro checks follow state resolution. The registry does not grant access to a paid page.
4. From `astro/`, run `npm test -- flag adminGameTools proPanelsCache adminChangelog leanGameHtml`. When adding paid content, test both subscriber rendering and the anonymous cache path. Review the preview with the owners. Promotion needs separate approval. From `astro/`, `node scripts/promote-flags.mjs <flag> ...` makes a promotion's edits (the admin Flags tab's button runs it in a workflow). Remove the evidence entry on promotion and keep the fallback until its retirement is approved.

## Reviewing old flags

Run `node scripts/flag-audit.mjs > flags.json` from `astro/`. The report checks declaration counts, preview coverage, and conflicting resolver gates. It includes the first recorded addition, most recent state transition and flags in preview for at least 90 days. These dates come from locally available non-merge Git history. A shallow clone limits them and an uncommitted state may have no date. The 90-day marker is advisory.

Literal references can include comments or miss dynamic calls. The fallback list is a review queue. Verify each branch and its rollout history before removing anything. The resolver gate column covers per-flag gates only. Page-level entitlements and cache behavior are exercised by the middleware and rendering tests.

### Choosing a fallback to review

Run `node scripts/flag-audit.mjs --review` for a Markdown summary grouped by owner. The report highlights enabled flags mentioned in one or two source files without a per-flag resolver gate. The small file count bounds the first code search. A single file can still affect every page. The report also separates gated flags, old previews, unknown history and declaration errors. The default JSON and exit checks are unchanged.

### Planning a retirement

Run these commands from `astro/` in a full-history checkout. Use `npm run --silent flags:audit` for machine-readable output.

```sh
npm run flags:audit -- --review
npm run flags:retire -- --dry-run <name> [<name> ...]
npm run flags:retire -- --apply <name> [<name> ...]
```

[Lifecycle policy](lifecycle.ts) assigns a review condition and kind to each flag. New names default to unclassified and cannot enter retirement review. Add ordinary releases to the release set explicitly. The subscription group, mixed access controls and per-flag Plus and Pro gates are retained. Other page-level access rules can apply even to a release. The policy never grants access. The JSON adds age, component, blockers and eligibility to each row and lists former declarations with their last removal commit under `retired`. History is advisory and can include renamed keys.

The 30-day public window is a review reminder. An explicitly selected younger release can still be proposed locally. Eligibility requires a full history, a recorded date, a public release with no resolver gate, a single recognizable Astro consumer and 30 days on. Shallow clones can preview edits only. The codemod recognizes direct imports from `utils/features` and a small set of expressions (a guarded JSX element, boolean prop variables and a guarded ternary with a second predicate). It preserves the other predicate. Unrecognized references, shared imports needing manual cleanup and multi-file consumers stop the batch. Source matches can be conservative.

1. Review the exact flags with the owner. Inspect dynamic names, page gates, reads and cache keys separately. An admin override is a rollback path. Approval to promote a feature does not authorize removing that path.
2. Start from clean sources. Dry run is the default. Review the proposed files and tests. Only `--apply` writes files, after planning the entire batch. Review the diff and replace obsolete override tests with behavioral assertions. The script never changes tests or merges a PR. It removes the matching release classification with the declaration.
   The writer locks this worktree, stages replacements and checks the source tree and HEAD before and after installation. Avoid concurrent source edits. A failed write rolls back unchanged edits. After a hard interruption or conflicting edit, inspect the lock directory from `git rev-parse --git-path flag-retirement.lock`. If present, `recovery.json` lists relative paths in order, with the first backup named `0.original`. Compare the originals, current files and Git diff before manually recovering and clearing a stale lock.
3. Compare public, preview and relevant subscriber renders against captured data. Exercise the old forced-off path to identify intentional differences. Run flag tests, type checking and CI. Record the reviewed change and revert commit procedure in the PR.

### Owner lifecycle dashboard

A named owner can open [Flag lifecycle](https://gameonpaper.com/admin/flag-lifecycle?admin_view=preview) from Admin or Flags. The preview lists registry states, owners and policy types. Filters overlap. A subscription check can guard only part of a page. Check actual route access separately.

For dates, literal reference counts and removal history, the web build optionally writes a server-only snapshot from main history. Local builds work without it and show unknown history. From a complete checkout in `astro/`, run `node scripts/flag-audit.mjs | node scripts/flag-governance.mjs snapshot` before building to reproduce it. The snapshot reflects the date on the dashboard. Missing or mismatched history cannot establish eligibility.

Use **Releases needing manual review** for blocked public releases and **Releases with multiple callers** to investigate shared code. The first eight possible callers appear in the row, with simple direct checks first. These conservative matches can include comments and partial names. Check the full audit before changing callers. **Releases still under observation** separates clean candidates younger than 30 days. The dashboard withholds readiness on a future audit, one older than seven UTC calendar days, conflicting dates, a changed owner or missing component proof. Run the full audit on current main before a draft. Weekly reports include next checks for older releases. These dashboard hints do not change the workflow's independent selection or the local dry run.

The [weekly workflow](https://github.com/saiemgilani/game-on-paper-app/actions/workflows/flag-lifecycle.yml) reports release flags enabled for 30 days, previews open for 90 days, missing literal references and repeated direct checks. Nesting warnings cover positive checks with the same locals in Astro and TypeScript. They do not cover aliases or dynamic calls. Existing tests check every owner's policy and condition.

To propose one grouped draft, the repository owner runs the workflow on main with one to five eligible names separated by spaces. A blank input is a report. A single ineligible name blocks the batch. The [Actions queue](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idconcurrency) serializes drafts with room for 100 pending jobs. The workflow checks for another cleanup, overlapping registry changes and a newer main before pushing and again before opening the draft. Review the final diff against the latest main because these checks cannot lock unrelated GitHub activity. If publication stops after the push, the summary identifies the branch and exact head to review. A rerun preserves that branch. The workflow uses its own token, so enable Actions PR creation and confirm CI runs after adding test changes. The draft still needs real-data comparisons, updated override tests, a rollback plan and review. It cannot merge or promote a flag.

### Evidence handoff and release checks

When a successful deployment overlaps a measurement, its gate queues a replacement even if no flag file changed. Full runs keep the newest pending job. Partial dispatches have their own queue so they cannot displace full measurements. Deploy reruns refresh all cards, ordered by completion time. A superseded measurement leaves the published cards untouched. Check the publish step for the actual SHA and method before relying on the evidence. A local build grades CLS only. The nightly run still covers every preview.

The Flags tab at `/admin/flags` shows the last full production build next to the running build. A recent index write can be a partial refresh. Compare both build identifiers, including the deployment run suffix. A retained or stale measurement keeps recorded votes visible but does not show the ready-to-promote heading. The banner checks the running registry and served routes. It does not replace the independent publication check or change the voting rules.

Run `node scripts/evidence-health.mjs` with authenticated GitHub CLI access to check the publication summary without writing to GitHub. Every measurement job checks the published branch again at the end, including superseded runs. Only a full production write advances `lastFullProduction`. Local and partial writes preserve the previous measurement time. Older indexes use the oldest card date and report the build as unverified. A superseded run with recent evidence warns while the replacement runs. A missing or invalid timestamp, or a measurement older than the 48-hour E10 window, fails the age check. Inspect the replacement queue and dispatch a full run on main if needed. Continue to verify the live app version and manifests before promotion.

Open `review.json` in the Actions artifact to triage by registry owner, gate, dependency or shared route. It covers the measured selection only. Review changed manifests and failed routes on each deployment, and recheck remaining items on the daily run. The queue cannot approve a gate. The basketball live strip uses the current NBA schedule and retains a final as a negative control. No live game means incomplete evidence. The admin login never proves owner access.

With the normal SDV credential in the environment, run these read-only commands from `astro/`:

- `node scripts/flag-evidence.mjs --no-browser --out ../evidence-data` checks the manifest's table freshness and exact projections. Choose an expendable output directory, which the command replaces. The browser checks remain incomplete.
- `node scripts/check-release-data.mjs` compares the combined player endpoint to the identity, season, game and split responses for both leagues. It also checks the four basketball search indexes and an NFL control. Any missing prerequisite exits nonzero. Run before adopting either endpoint, independent of the current site's CI.

The CFB Luck preview retries only an unknown Luck column error against the same bounded season. Keep the projection check blocking until the schema deploys. Remove the compatibility read when both 2004 and 2025 pass E1 and rendered ranks match the captured release. For NFL team and special-teams panels, verify the historical loads and schema deploy. For CFB WAR and NFL props, verify the first load and exact player or game filters. A 404 does not identify the missing upstream stage. Never fill an unavailable panel with zeroes.
