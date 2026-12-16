// Champions history (S13): open the college list, scroll to the BCS years, follow the newest champion to its
// team-season page, then the NFL list and its newest Super Bowl's game page. The evidence build forces every
// 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/history/champions', { waitUntil: 'networkidle', timeout: 90_000 });
  const rows = await page.locator('#champions-table tbody tr').count();
  if (rows < 20) throw new Error(`the college list has ${rows} rows`);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, 1600);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -1600);
  await page.waitForTimeout(800);
  await Promise.all([
    page.waitForURL(/\/year\/\d{4}\/team\/\d+/, { timeout: 60_000 }),
    page.locator('#champions-table tbody tr').first().locator('td').nth(1).locator('a').first().click(),
  ]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
  await page.goto(base + '/nfl/history/champions', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#champions-table tbody tr').count()) < 20) throw new Error('the NFL list is short');
  await page.waitForTimeout(1500);
  await Promise.all([
    page.waitForURL(/\/nfl\/game\/\d+/, { timeout: 60_000 }),
    page.locator('#champions-table tbody tr').first().locator('td').nth(2).locator('a').click(),
  ]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
};
