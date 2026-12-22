# Football preview release checks

From `astro`, run `node scripts/check-football-contracts.mjs` with `SDV_AUTH_TOKEN` supplied by the normal secret store.
This read-only check calls the production Data API directly. It bypasses the app's caches and compatibility reads.
Run it before promoting the five football previews or removing the Luck fallback. It does not need an admin session.

Each output line gives the flag, sample identity, HTTP status, OpenAPI registration (`listed`), dataset timestamp
(`ingested`) and sample result. The check exits 1 if a stamp is missing, a sample fails or either Luck season fails
parity. An unlisted path with a 404 and no ingestion stamp calls for release investigation. Verify producer output,
catalog registration, first load and the deployed API independently. A 404 alone cannot localize the failure.

| Flag | Release requirement |
|---|---|
| `cfb-luck` | Publish sdv-db #442's fifteen selectable fields. Compare unprojected and projected responses for all 136 teams in 2025 and 118 in 2004. Both must also match the independent parquet extracts for the board's rates, ranks and identities. Preserve nulls for zero opportunities. |
| `cfb-player-war` | Verify the first load and API after sdv-db #439. Confirm the 2025 passer and 2026 receiver have both passing and total WAR. A successful empty result can describe an unrated player. A missing endpoint degrades the page. |
| `nfl-team-breakdowns`, `nfl-special-teams-phase` | Verify sdv-db #433, the initial backfill and deployment. Test 1999, 2025 and 2026 on both endpoints. Require all projected fields, even nullable ones. |
| `nfl-props` | Verify actual market lines on game 401873094. Require at least one mapped athlete with a supported stat and finite line. Model projections cannot stand in for market lines. Confirm the rendered panel in an authorized Pro session. |

The Luck preflight makes two large full-season reads, so it runs on demand. `fullMatches` checks the independent
oracle. `matched` additionally requires a complete selectable response and agreement across all 15 fields.
A passing fallback alone never clears the alert. If data is republished, review any oracle drift against the dated
release before refreshing [captured fixtures](../astro/test/fixtures/README.md#cfb-luckjson).

After the checks pass, run the standard evidence workflow on the deployed version. Confirm browser results, access
gates and review decisions independently. This script never changes flags or publishes cards.
