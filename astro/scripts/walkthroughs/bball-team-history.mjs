// Team history ('bball-team-history'), then two teams' whole series ('bball-series-history'). Boston and New York: a stat added, ranks shown, the numbers opened;
// then every meeting on the team comparison. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/nba/teams/history?team=1610612738&stats=adj_net_rtg', { waitUntil: 'networkidle', timeout: 90_000 });
  const charts = page.locator('#team-history [data-stat]');
  if ((await charts.count()) !== 1) throw new Error('expected one chart');
  const pick = async (id, label) => {
    const from = page.url();
    await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), page.locator(id).selectOption({ label })]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1000);
  };
  await pick('#team-history-add', 'eFG%');
  if ((await charts.count()) !== 2) throw new Error('the added stat has no chart');
  await pick('#team-history-show', 'Ranks');
  await page.locator('#team-history-numbers summary').click();
  await page.waitForTimeout(1000);
  await page.goto(base + '/nba/teams/compare?ids=1610612738,1610612752&season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const series = page.locator('#series-history');
  await series.scrollIntoViewIfNeeded();
  await series.locator('summary').click();
  if ((await series.locator('details tr[data-meeting]').count()) < 20) throw new Error('the older games did not open');
  await page.waitForTimeout(1500);
};
