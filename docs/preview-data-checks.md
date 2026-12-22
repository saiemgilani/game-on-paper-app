# Release checks for football and basketball previews

Run from `astro/` with the locked dependencies and the normal read-only
`SDV_AUTH_TOKEN`. The scripts print diagnostics, never response bodies or tokens.
An incomplete read or a missing column blocks the corresponding decision.
These commands cannot change access or publish a release.

## Football

Run `node scripts/check-football-contracts.mjs` after a producer release and
again after ingestion. Inspect the individual JSON lines. Each contract needs
its projected columns, a metadata timestamp and a matching sample in addition
to its OpenAPI entry.

- For CFB Luck, verify both 2004 and 2025 against the captured boards. A full
  row fallback matching all teams does not prove the projection works.
- For CFB WAR, NFL adjusted breakdowns and special teams phase, confirm the
  first successful load. For NFL props require real mapped player markets.
- For NFL usage, compare the published 2025 and 2026 boards to game credits.
  Exclude the preseason and exhibitions and retain the postseason. Each
  player-team share divides touches by team touches in games with that player's
  credits. The default ranking requires 30 opportunities, then takes the top
  150 by touch share. Inspect ties at the cutoff. Both the leaderboard and
  player tiles share this evidence. A failure after a successful release
  can mean ingestion has yet to catch up. Check the producer's paired files
  with `python -m nfl_espn_build.usage_guard --out <release-root> -s 2026`
  in nfl-data before requesting another publication.

## Basketball

Run `node scripts/check-basketball-order.mjs` before switching to the corrected
play order. All four leagues must return the new field alongside the same
scoring plays, the original play-number probability join and the scheduled
final. For NBA game 401909281 the 13 score decreases must disappear. Examine
any other decrease against the scorer's corrections before proceeding. Do not renumber plays.

For feed lag use [the calendar and producer checks](basketball-freshness.md).
A future bracket with placeholders cannot validate a completed tournament.

## Browser checks

Run `node scripts/check-game-freshness.mjs nfl --live` during a game, then
replace `--live` with recent and historical game IDs. Repeat for `cfb` and
`nba`. Retain the timestamp, build, score and cache context. A challenge,
no game in progress or an unavailable processor leaves the gate open.

Use the owner access matrix to inspect guest denials and paid previews,
then repeat with real plan sessions. Confirm the NFL fourth-down league,
season and team survive form submission, including the preview prefix.
Check a roster and individual player report against the same published MBB
season, and verify Portal and file permissions separately. An owner frame
cannot certify the private cap or odds stores. Check both EPA totals against
game rows before and after a date change and after an incomplete box. Keep
owner, licensing and live checks separate from automated coverage.
