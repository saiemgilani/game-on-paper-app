// TFD-1 ('weekly-leaders'): from the 2026 passing board, pick "Week 13" in the Week select and land on that week's
// board (a Game and a Line column); switch the metric to EPA/Play, which keeps the week; then open the scoreboard
// and scroll to its Top performances list. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/year/2026/players/passing', { waitUntil: 'networkidle', timeout: 90_000 });
  // the selects are client:idle islands; a change before one hydrates does nothing
  const week = page.locator('astro-island:not([ssr]) select[aria-label="Week"]');
  await week.waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/week=13/, { timeout: 60_000 }), week.selectOption('13')]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('table[data-week="13"]').count()) !== 1) throw new Error('no week 13 board');
  await page.waitForTimeout(2000);
  const metric = page.locator('astro-island:not([ssr]) select[aria-label="Metric"]');
  await metric.waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/sort=EPAplay.*week=13|week=13.*sort=EPAplay/, { timeout: 60_000 }), metric.selectOption('EPAplay')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
  await page.goto(base + '/', { waitUntil: 'networkidle', timeout: 90_000 });
  const strip = page.locator('#top-performances');
  if ((await strip.count()) !== 1) throw new Error('no Top performances on the scoreboard');
  await strip.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
};
