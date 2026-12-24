// The spread chart beside the men's college leaderboard ('bball-spread-chart', 2025-26, a finished season). The evidence
// build forces every 'preview' flag on. Open the chart (folded on phones), then sort by another column: the chart
// follows the sort.
export default async (page, base) => {
  await page.goto(base + '/mbb/leaderboards?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const chart = page.locator('#lb-spread');
  if ((await chart.count()) !== 1) throw new Error('expected one spread chart above the board');
  const open = async () => {
    const plot = chart.locator('[role="img"]');
    if (!(await plot.isVisible())) await chart.locator('summary').click();
    await plot.waitFor({ state: 'visible', timeout: 5000 });
    await chart.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    return plot.getAttribute('aria-label');
  };
  const before = await open();
  const next = page.locator('#lb-table th a[data-col="o_rapm"]').first();
  const href = await next.getAttribute('href');
  await Promise.all([page.waitForURL((u) => u.href.includes('sort='), { timeout: 30_000 }), next.click()]);
  await page.waitForLoadState('networkidle');
  if ((await open()) === before) throw new Error(`the chart did not follow the sort to ${href}`);
};
