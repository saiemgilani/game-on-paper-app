// Metric pages ('metric-pages'). The evidence build forces every 'preview' flag on. From the list to a metric's front page, its
// 2025 board, one conference of it, then the same conference's board of another metric. Throws when a step lands elsewhere.
export default async (page, base) => {
  const at = async (path, press) => {
    await Promise.all([page.waitForURL((u) => u.pathname === path, { timeout: 90_000 }), press()]);
    await page.locator('[data-flag="metric-pages"] h1').waitFor();
    await page.waitForTimeout(1200);
  };
  await page.goto(`${base}/metrics`, { waitUntil: 'load', timeout: 90_000 });
  const main = page.locator('[data-flag="metric-pages"]');
  await at('/metrics/defense-epa-per-play', () => main.getByRole('link', { name: 'Defensive EPA per Play', exact: true }).click());
  if (await main.locator('#metric-all-time tbody tr').count() !== 5) throw new Error('the best seasons list is not five rows');
  await at('/metrics/defense-epa-per-play/2025', () => page.locator('#metric-page-season').selectOption({ label: '2025' }));
  await at('/metrics/defense-epa-per-play/2025/sec', () => page.locator('#metric-page-conference').selectOption({ label: 'SEC' }));
  if (await main.locator('#metric-board tbody tr').count() !== 16) throw new Error('the 2025 SEC board is not its 16 teams');
  await at('/metrics/defense-success-rate/2025/sec', () => page.locator('#metric-page-metric').selectOption({ label: 'Defensive Success Rate' }));
};
