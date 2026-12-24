// Lineup bubbles on the team page ('bball-lineup-bubbles'): Boston 2025-26, a finished season, one player's units picked out. The evidence build
// forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/nba/team/1610612738?season=2026&unit=3#lineups', { waitUntil: 'networkidle', timeout: 90_000 });
  const chart = page.locator('#lineup-bubbles');
  await chart.scrollIntoViewIfNeeded();
  const faint = () => chart.locator('circle[fill="currentColor"]').count();
  if ((await faint()) !== 0) throw new Error('nobody is picked, so no unit should be faint');
  await page.waitForTimeout(1000);
  const from = page.url();
  await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), chart.locator('select').selectOption({ label: 'Jaylen Brown' })]);
  await page.waitForLoadState('networkidle');
  await chart.scrollIntoViewIfNeeded();
  if ((await faint()) === 0) throw new Error('no unit was set apart from the picked player');
  await page.waitForTimeout(1500);
};
