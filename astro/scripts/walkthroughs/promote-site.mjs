// Promotion tour, site-wide (feat/promote-ready-flags): the 2026 week-13 scoreboard (compact rows on a phone,
// 'scoreboard-compact'; full names, 'scoreboard-full-names'; spice cues, 'spice-cues'), the whole-card game link
// ('scoreboard-card-link') and the data-status table on /data-sources ('data-status'). See _promote-tour.mjs.
import { tour, visit } from './_promote-tour.mjs';
import cardLink from './scoreboard-card-link.mjs';

export default tour('site', [
  // scoreboard-compact (#540), scoreboard-full-names and spice-cues (feat/promote-proof-flags) are all public; spice cues
  // show on live games only, so a finished week shows the full names and the compact rows
  ['scoreboard-2026-week-13', visit('/year/2026/type/2/week/13', { scrolls: 5 })],
  ['scoreboard-card-link', cardLink],
  ['data-status', async (page, base) => {
    await visit('/data-sources', { scrolls: 0 })(page, base);
    const heading = page.getByRole('heading', { name: /freshness/i }).first();
    if ((await heading.count()) < 1) throw new Error('no Freshness section on /data-sources');
    await heading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    const table = page.locator('table').filter({ hasText: /Live from ESPN/i });
    if ((await table.count()) < 1) throw new Error('no data-status table (no "Live from ESPN" row)');
    await table.first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
  }],
  // held (stay 'preview'): one bio still to come; the agent tour stays unlisted
  ['held-about-page', visit('/about', { scrolls: 3 })],
  ['held-agent-demo', visit('/for/agents', { scrolls: 3 })],
]);
