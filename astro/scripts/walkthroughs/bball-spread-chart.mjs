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
    // the summary, and every dot's name, value and place
    const dots = await plot.locator('span[title]').evaluateAll((els) => els.map((e) => `${e.title}|${e.style.left}|${e.style.top}`));
    return { label: await plot.getAttribute('aria-label'), dots };
  };
  const before = await open();
  // which board a bare URL opens on depends on the flags (teams without Plus), so take the last column it is not sorted by
  const table = page.locator('#lb-table');
  const next = table.locator(`th a[data-col]:not([data-col="${await table.getAttribute('data-sort')}"])`).last();
  const href = await next.getAttribute('href');
  await Promise.all([page.waitForURL((u) => u.href.includes('sort='), { timeout: 90_000, waitUntil: 'commit' }), next.click()]);
  await page.waitForLoadState('networkidle');
  const after = await open();
  if (after.label === before.label || after.dots.join() === before.dots.join()) throw new Error(`the chart did not follow the sort to ${href}`);
};
