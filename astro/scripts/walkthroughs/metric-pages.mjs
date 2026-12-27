// Metric pages ('metric-pages'). The evidence build forces every 'preview' flag on. From the list to a metric's page, another
// metric of its group, then that metric's leaderboard. Throws when a step lands elsewhere.
export default async (page, base) => {
  const at = async (path, press) => {
    await Promise.all([page.waitForURL((u) => u.pathname === path, { timeout: 90_000 }), press()]);
    await page.locator('h1, h2').first().waitFor();
    await page.waitForTimeout(1200);
  };
  await page.goto(`${base}/metrics`, { waitUntil: 'load', timeout: 90_000 });
  const main = page.locator('[data-flag="metric-pages"]');
  await at('/metrics/defense-epa-per-play', () => main.getByRole('link', { name: 'Defensive EPA per Play', exact: true }).click());
  if (await main.locator('#metric-all-time tbody tr').count() !== 5) throw new Error('the best seasons list is not five rows');
  await at('/metrics/defense-success-rate', () => page.locator('#metric-page-metric').selectOption({ label: 'Defensive Success Rate' }));
  const board = new URL(await main.locator('#metric-leaderboard').getAttribute('href'), base);
  await at(board.pathname, () => main.locator('#metric-leaderboard').click());
  if (!(await page.locator('table tbody tr').count())) throw new Error('the leaderboard has no rows');
};
