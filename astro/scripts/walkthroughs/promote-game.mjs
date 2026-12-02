// Promotion tour, game page (feat/promote-ready-flags): the Team Stats "Box Score" ('official-team-box'), the player
// sections' "Show only" quarter select ('player-quarter-filter'), the Share menu ('share-card') and the Fourth Down
// Decisions panel with its near-tie column ('decision-near-ties'). Runs the committed flows for each in one clip; see
// _promote-tour.mjs. The evidence build forces every 'preview' flag on, so the clean URLs render them.
import { tour, visit } from './_promote-tour.mjs';
import officialBox from './official-box.mjs';
import playerQuarterFilter from './player-quarter-filter.mjs';
import shareCard from './share-card.mjs';
import decisionSummary from './decision-summary.mjs';

export default tour('game', [
  // promoted by feat/promote-proof-flags (the #540 proof run proved them)
  ['official-team-box', officialBox],
  ['player-quarter-filter', playerQuarterFilter],
  ['share-card', shareCard],
  ['decision-near-ties', decisionSummary],
  // held (stays 'preview' until the producer's biggest swing skips the opening plays), shown for the annotated walkthrough:
  // the evidence build renders every preview flag
  ['held-game-story', async (page, base) => {
    await visit('/game/401858540', { scrolls: 0 })(page, base);
    const story = page.locator('#game-story');
    if ((await story.count()) < 1) throw new Error('no #game-story panel');
    await story.first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(3000);
  }],
  // 2026 Boise State 64, Colorado State 38: the first 64-38 FBS vs FBS final since 2001
  ['final-score-first', async (page, base) => {
    await visit('/game/401860911', { scrolls: 0, settle: 3500 })(page, base);
    if ((await page.getByText('First 64-38 final', { exact: false }).count()) < 1) throw new Error('no first-final badge');
  }],
]);
