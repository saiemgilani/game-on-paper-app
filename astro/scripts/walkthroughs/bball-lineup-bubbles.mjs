// Lineup bubbles on the team page ('bball-lineup-bubbles', and any stat on either axis over the league, 'bball-lineup-axes'): Boston 2025-26, a
// finished season, fives against the league's, two other stats, then one player's units picked out. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/nba/team/1610612738?season=2026&unit=5#lineups', { waitUntil: 'networkidle', timeout: 90_000 });
  const chart = page.locator('#lineup-bubbles');
  await chart.scrollIntoViewIfNeeded();
  const faint = () => chart.locator('circle[fill-opacity="0.2"]').count();
  if ((await faint()) !== 0) throw new Error('nobody is picked, so no unit should be faint');
  if (!(await page.locator('#lineup-bubbles-league').count())) throw new Error('the league is not behind the team');
  await page.waitForTimeout(1000);
  const pick = async (id, label) => {
    const from = page.url();
    await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), page.locator(id).selectOption({ label })]);
    await page.waitForLoadState('networkidle');
    await chart.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
  };
  await pick('#lineup-bubbles-x', 'DRtg');
  await pick('#lineup-bubbles-y', 'ORtg');
  if (!/lower is better/.test(await chart.locator('svg').innerText().catch(() => chart.locator('svg').textContent()))) throw new Error('defense across should say that lower is better');
  await pick('#lineup-bubbles-player', 'Jayson Tatum');
  if ((await faint()) === 0) throw new Error('no unit was set apart from the picked player');
  await page.waitForTimeout(1500);
};
