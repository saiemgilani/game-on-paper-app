// Promotion tour, team pages (feat/promote-ready-flags): the team profile as a history hub ('team-hub'), the CFB
// team-season Schedule Effect ('cfb-schedule-effect') and Special Teams ('cfb-special-teams-phase') panels, and the
// head-coach Situations board ('coach-situations'). Runs the committed flows in one clip; see _promote-tour.mjs.
import { tour, visit } from './_promote-tour.mjs';
import teamHub from './team-hub.mjs';
import scheduleEffect from './cfb-schedule-effect.mjs';
import specialTeams from './special-teams-panel.mjs';
import gameSetFilter from './game-set-filter.mjs';

export default tour('team', [
  ['team-hub', teamHub],
  ['cfb-schedule-effect', scheduleEffect],
  ['cfb-special-teams-phase', specialTeams],
  ['coach-situations', async (page, base) => {
    await visit('/coaches/situations', { scrolls: 3 })(page, base);
    // the board select lists Situations beside the six boards
    const opt = page.locator('#coach-board option', { hasText: /situations/i });
    if ((await opt.count()) < 1) throw new Error('no Situations option in the board select');
  }],
  // held (stays 'preview'): the TBD-opponent rows in the CFB 2026 opponent splits come first
  ['held-game-set-filter', gameSetFilter],
]);
