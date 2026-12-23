# Checking preview season products

All panels below retain their existing flags. Promotion requires direct Data API evidence. A successful render alone cannot certify ingestion.

| Panel | Source before first load | Required direct checks |
|---|---|---|
| CFB Luck | Validated full season rows only for the known unknown-column error | Both 2004 and 2025 projections, ranks and roster parity after sdv-db #442 |
| CFB player WAR | cfb_player_war | 2025 QB 5164313 and 2026 receiver 5079720 after #439 |
| NFL team breakdowns and special teams | nfl_adjusted_breakdowns and nfl_special_teams_phase | 1999, 2025 and 2026 samples after #433 |
| NFL props | No alternate source | Pro access and published lines for 401873094 |
| College schedule effect | Direct API only | Compare 2025 and 2027 for Duke (150) and South Carolina (2579) against the matching release, including the complete season sum |
| Basketball game order | No alternate source | All four final scores and reconstructed probability curves after #444 and the season rebuild |
| NCAA RAPM and coach seasons | No alternate source | Current player and coach metrics, plus prior season controls |

## Diagnosing a failure

From `astro`, supply an authorized `SDV_AUTH_TOKEN` in the environment. Run these read-only commands independently. A nonzero status calls for investigation even if an optional panel renders.

- `node scripts/check-football-contracts.mjs` checks the football samples, both Luck rosters and NFL usage.
- `node scripts/check-basketball-order.mjs` pairs each probability with its original play ID and checks the deltas in corrected order. An unavailable order column blocks the curve check. If the column works but the curve fails, check whether the warehouse rebuilt win probability, stories and game pages on the same cut before advancing #940.
- `node scripts/check-basketball-freshness.mjs` compares current and prior schedules with the feeds. Check the ncaa_mbb_rapm or ncaa_wbb_rapm season asset. Within-team RAPM is a different model. College coach products are built by hand after the season with explicit seasons. Verify the NCAA roster captures and the producer's 95% coverage floor before the manual run. Empty playoffs before the first final are expected.
- `node scripts/flag-evidence.mjs --no-browser --out <output-directory>` checks the two college ledger samples alongside the other data contracts. Compare the team and year with the preview and check both the per-game adjustments and the mean adjusted margin.

### Football season checks

From `python` with the same environment, run these checks before changing release status.

- `uv run --locked python -m tools.preview_parity` verifies GitHub asset sizes and digests, then compares every team or player and field with the direct API for the control seasons. Unknown tables, truncated responses, mismatched keys and moving releases fail closed. Check the deployed catalog revision and physical tables first. A registered dataset still needs ingestion. If the table exists and reads fail, verify projection, API discovery and grants before asking for another load.
- `uv run --locked python -m tools.cfb_coverage` reports the Indiana interception and strictly lower values on the current feed. Rank is one plus the number of lower scores. Ties share a rank. Missing values make the result provisional. This check samples the tails and cannot certify every game. Match the season inventory and check the displayed row against the same cut before publication.
- For an independent replay, run `uv run --locked python -m tools.football_extremes CUT --target 401874295199 --reference CAPTURE` on two captures of the same games. Do not mix a prior replay with a newer live ranking.
- The coverage check also compares partial stories with schedule finals for 2007–2013 and 2024. The script checks dataset timestamps before and after the reads and discards results if a feed changes. Schedule counts include games outside play coverage. Any missing final blocks a claim of complete coverage. Check `controls_passed` separately for the historical labels. The controls cover 42 truncated games, seven early finals and one full-length game. A null partial count means the indicator is unavailable. Confirm the upstream partial-game revision, rebuild the affected story seasons and refresh the API snapshot. Inspect the partial label on 302450005 and 272580024 and its absence on 401628333.

### Basketball controls

The order check also reconstructs period totals and verifies the signed largest swing by play number against the story. Compare the rendered game page before rollout. The college ledger reader uses the direct table only. Its two release paths were removed after 106 games across the four control samples agreed on all 29 fields.

## Removing the temporary bridge

Only an exact unknown-table 404 for one of the three allowlisted public products can reach the authenticated processor. It selects the requested player or team from a fixed season Parquet release. Busy processors decline immediately. A worker caches two seasons per product for 15 minutes and a failed download for one minute. The edge can retain a successful response for another 15 minutes. No SDV token or user credentials travel to GitHub.

When direct samples pass, compare the release and API rows on the same published cut and remove that product from `python/preview_releases.py` and `astro/src/resources/sdv/previewRelease.ts` with its reader branch. After the last product, remove the authenticated route. Retain the independent sample checks.
