// Team Stats by period (G1): on a college final, switch the panel's View from Tables to By period (the tables and their
// "Show only" select give way to one heat matrix), then back. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('astro-island:not([ssr]) #span-stats').waitFor({ state: 'attached', timeout: 30_000 });
  const view = page.locator('#team-stats-view');
  const matrix = page.locator('#period-matrix');
  const overall = page.locator('#team-stats astro-island').first();
  await view.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.mouse.wheel(0, -120);
  await page.waitForTimeout(1500);
  await view.selectOption('matrix');
  if (!(await matrix.isVisible()) || (await page.locator('#span-stats').isVisible())) throw new Error('By period did not replace the tables');
  const rows = await matrix.locator('tbody tr').count();
  if (rows < 12) throw new Error(`the matrix has ${rows} rows`);
  await page.waitForTimeout(2500);
  await matrix.locator('.table-responsive').evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' }));
  await page.waitForTimeout(2000);
  await view.selectOption('tables');
  if ((await matrix.isVisible()) || !(await overall.evaluate((el) => !el.hidden))) throw new Error('Tables did not come back');
  await page.waitForTimeout(1500);
};
