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
  // proof-: flags this run proves but #540 does NOT promote (they stay 'preview'); the evidence build forces them on
  ['proof-official-team-box', officialBox],
  ['player-quarter-filter', playerQuarterFilter],
  ['share-card', shareCard],
  ['proof-decision-near-ties', decisionSummary],
  // held (stays 'preview'), shown for the annotated walkthrough: the evidence build renders every preview flag
  ['held-game-story', async (page, base) => {
    await visit('/game/401858540', { scrolls: 0 })(page, base);
    const story = page.locator('#game-story');
    if ((await story.count()) < 1) throw new Error('no #game-story panel');
    await story.first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(3000);
  }],
  ['held-final-score-first', visit('/nfl/game/401772902', { scrolls: 0, settle: 3500 })],
]);
