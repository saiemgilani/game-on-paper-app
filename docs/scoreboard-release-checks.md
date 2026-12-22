# Scoreboard and team-page release checks

Use the [visual review matrix](../CLAUDE.md#visual-verification--required-for-any-ui-change) and the [shared page checks](shared-page-checks.md). Record the build ID, game IDs, capture times and seasons. Use the same inputs for base and candidate.

## Order and navigation

1. Pick a week with an in-progress game that kicked off later than a completed game. Check the NFL scoreboard publicly and the college board in preview. The 2026 Delaware–Miami (Ohio) bowl, 401874409, demonstrated the mobile ordering problem. A final cannot test the live state.
2. Compare game links in the compact list and desktop grid, excluding the separate red-zone links. The order must agree for Live first, closest projected margin, closest win percentage and quality. In Live first the in-progress game leads both lists. Verify the same fallback when ratings are unavailable. Keep dated kickoff groups when Live first is active. A page without the sort control keeps its chronological phone slots.
3. On a narrow screen, toggle My Teams on and off. Check visible rows and slot headings, including when a time slot has no matching games. Open a game and return to the current scoreboard. Check the next automatic refresh while the game is still live.
4. Repeat at 320 CSS pixels and with text zoom. Check keyboard focus and horizontal scrolling inside wide tables, without page-wide overflow.

## Team performance

- Compare the same Kansas City season (team 12, 2025) with both NFL preview panels populated. Confirm the same rows, captions and ranks. An unavailable panel can make a misleadingly fast comparison.
- Compare Duke (MBB 150) and South Carolina (WBB 2579) in 2025. Open Every game by keyboard. Each schedule-effect table has 39 games. Verify the date, opponent link, neutral-site marker and all five numeric columns on every row.
- For server latency, capture the season requests after the ESPN identity check. Team, schedule and summary reads should overlap. Distinguish cold reads, cached responses and failures. An unavailable schedule or summary must keep the response out of cache.
- For rendering, alternate base and candidate runs, with the same viewport, CPU and network settings. Compare medians, LCP element, DOM, transferred bytes and layout shift. A saved HTML replay measures browser rendering only. For a release decision, inspect the end-to-end measurements in PR evidence.

## Source and prediction review

Use an authorized owner session with the source switch in preview. Do not pin an override. NBA 401809243 (double overtime) and WNBA 401856986 are useful cross-source controls.

1. Request ESPN, then each other available option. Compare requested and served source, fallback marker and the final score with the processor response. A fallback does not validate the requested adapter. Keep failures and unsupported leagues explicit.
2. Check increasing game play numbers and compare the ordered sequence of period and both scores at each scoring change. Check non-scoring differences separately. The two controls have 136 and 81 score changes respectively in the December 2026 captures. The source feeds have different play counts even when those scoring sequences agree.
3. Verify owner responses use no-store. Open the same URL in a fresh guest session. The admin control and provenance must be absent. A preview-only league can return 404 to guests.
4. For each prediction tracker, use the scored count from the tracker, excluding pending records and predictions recorded at or after the final event's actual scheduled start. Review the excluded and undecided counts separately. A count of KV keys with final scores alone is insufficient. Record the agreed per-league sample requirement and the reviewer's decision alongside the evidence. Keep sample qualification pending if either is absent. Never reconstruct a prediction from a final.

Before opening NBA, WNBA, MBB or WBB to the public, record separate design decisions for each league. Review the landing and empty states, navigation, tool links, available export routes and access controls.
