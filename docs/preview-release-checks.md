# Preview release checks

Use a clean checkout of the serving revision. The workflow reports how long it has been since the last full production measurement. A partial refresh, local run or superseded measurement cannot renew it. A legacy production index without the marker uses the oldest available measurement across the index and all cards. Local, mixed or undated cards cannot reset the clock.

1. Read the current `app_version` at [the authenticated version endpoint](https://gameonpaper.com/admin/api/version).
2. From the repository root run `node astro/scripts/check-evidence-publication.mjs --live "<app_version>"` with GitHub read access. Require zero differences and review the individual grades. If a newer build superseded the run, follow its replacement first.
3. Run `node astro/scripts/check-team-epa.mjs` with a read-only `SDV_AUTH_TOKEN`. It checks every prefix of five series from independent schedule and box reads for Alabama and New England. The six historical windows have fixed game counts to catch missing finals. Investigate discrepancies before revising those counts.

## Paid reports

A named owner can read [access source status](https://gameonpaper.com/admin/api/access-sources?admin_view=preview) alongside the [plan matrix](https://gameonpaper.com/admin/access?admin_view=preview). This read-only check accepts no object key, customer or route input. It returns fixed status labels. Keep cookies and private files out of PRs and artifacts.

| Check | Interpretation |
|---|---|
| Nets cap | `present` means the normal server reader can resolve a Brooklyn sheet and recognizes the fields to strip. During a release outage the reader can reuse its last copy for up to 24 hours. `unconfigured` means the Worker lacks the release token. `unsupported` blocks use of unrecognized admin fields. |
| Odds | The odds JSON must exist in the private Pro bucket. |
| MBB | Check both the current and previous season for the player and roster examples. The renderer falls back to the previous season during rollover. |
| Object results | `present` means nonempty metadata from R2 HEAD. `empty` and `absent` require publisher follow-up. `unavailable` indicates a read failure. `unconfigured` indicates a missing binding. |

After confirming availability, check allowed and denied plans on each route in the matrix. Verify the correct season and content with an authorized session, then verify the anonymous and reviewer boundaries. A successful metadata check alone cannot certify a paid route. Keep file downloads and billing actions outside preview checks.

## Manual gates

- For live-game checks, record the game, source timestamp, and the before and after state across a real refresh. Finals cannot establish live behavior.
- Check alternate sources against the same completed game and compare the score, play order and source label. Record unavailable adapters separately.
- Count only pregame snapshots with final scores for prediction review. Never backfill a missed prediction after kickoff.
- Keep owner decisions, design signoffs and NGS licensing with the responsible reviewers. The evidence scripts do not grant approval.
