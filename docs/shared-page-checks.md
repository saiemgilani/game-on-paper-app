# Shared page verification

The public glossary uses one canonical URL, `/glossary/`. Its NFL mirror has an NFL title, social title and heading. The about and pricing pages share the site's canonical URLs and use the current league's navigation. Keep preview routes out of the public smoke list until promotion.

1. Run `npm test -- siteMirrors glossaryBySport smokeChecks` in `astro/`. The render checks cover guest → authenticated admin → guest on both leagues. Only a real admin receives the administrative feedback form. A preview cookie alone does not grant access. Eligible subscribers use the separate account endpoint.
2. After deployment, check the public smoke job for both glossary routes. Open each as a guest, then as an authenticated administrator and again as a guest. Compare the document title, H1, home link, canonical URL, feedback availability and app version in the footer. Verify a fresh signed-in response from the new build before attributing a difference to caching. Never paste a viewer cookie into a ticket.
3. The glossary has a one-day fresh lifetime and one day of stale revalidation. A public copy can lag a deployment. If it is stale, verify the expected route and Worker version. With owner approval, purge only the `glossary` tag for the affected zone, then check both public URLs twice. Do not purge unrelated tags or the entire zone. If a guest receives an admin form, treat it as a cache isolation failure and inspect middleware and Worker bypass handling before any rollout.
4. On a phone, check landscape, zoom, 320 CSS pixels, tab order and the brand link's accessible name. A single responsive viewport must allow zoom. The decorative shield is silent, including the Plus variant.

The weekly glossary link check reports blocked destinations separately. A 403 does not establish a broken citation. Confirm redirects and the final article before replacing it.

## Basketball shot filters

Use `/preview/nba/game/401909088` and `/preview/wbb/game/401919954?garbage=out` with authorized preview access. The full charts are server-rendered. Scroll to the shot chart or navigate to its anchor, select a team, verify the URL includes `shot_team` and check that the team and players match the box. On a narrow screen, check both themes. The initial page should not load the filter island while the section is far below the viewport.

## Game scores and preview navigation

From `astro/`, run `node scripts/check-game-freshness.mjs cfb 401874408 401752696` or
`node scripts/check-game-freshness.mjs nfl 401873139 401772944`. For NBA, run
`node scripts/check-game-freshness.mjs nba 401910168 401766458`. Choose current ESPN game IDs for each release.
During a game, replace the IDs with `--live` to discover in-progress games on that league's ESPN scoreboard.
No live games, unavailable scoreboards, an unexpected canonical URL and a build change between visits all
leave the check open and exit nonzero. Confirm the selected game manually when the scoreboard omits it.
The probe records the ESPN state before and after two anonymous requests, the public score from the page title,
the build in the footer and cache metadata. Only matching scores during a stable window exit zero. A challenge,
a state change or missing data leaves the comparison open. Check clock, play progression, release identity and
fallback age separately with the [release checklist](README.md#football-release-checks).

With an authorized owner, compare the Kansas City EPA timeline for 2025-08-01 through 2026-02-28
before and after moving the start to 2024-12-01. Expect 17 and 25 games. Keep the owner preview
selection through the date change. On the college Luck board, check the 2025 and 2004 seasons, sort
and change the conference filter at 320 and 390 pixels with team images blocked. A guest entering
the owner query alone must not gain access.

Run `npm run walkthrough -- --steps scripts/walkthroughs/plus-fourth-downs.mjs` with `BASE`
pointing at the authorized preview surface. Separate guest and signed-in sessions using the
walkthrough's private cookie input. The pricing card covers the guest path only. With a Plus session
and NFL enabled, verify 32 teams, the Kansas City board count against its decision rows and a smaller
set after filtering for disagreements. Start from the Plus home page separately to check the return link.
Use `scripts/walkthroughs/team-epa.mjs` on the same surface to compare chart totals with the last
running row before and after shortening the date range.

An allowed plan can still lack a backing file. For Pro odds, verify the bucket binding and current
odds document. For Brooklyn's cap sheet, verify the configured private release reader and team coverage.
Do not substitute an admin identity to make a paid preview pass.

The flag workflow artifact's `review.json` groups failed and lagging reads in `sources`, with affected
flags and the available ingestion stamp. Check season-producing jobs once per dataset. Confirm a
postseason has started before diagnosing a late series or tournament feed. WBB RAPM and college
coaching rosters have separate producers. The grouped list leaves all per-flag grades intact.
