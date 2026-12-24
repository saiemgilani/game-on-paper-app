// The four football team pages (ACC-2026-0545, 0546, 0547, 0550): sort the roster board, compare two teams from different
// seasons with the form, read a series, and open a team's history from its page.
export default async (page, base) => {
  const open = async (path) => {
    const res = await page.goto(base + path, { waitUntil: 'networkidle' });
    if (!res || res.status() >= 400) throw new Error(`${path}: HTTP ${res?.status()}`);
    await page.waitForTimeout(800);
  };
  await open('/rosters');
  await page.click('#roster-table thead a:has-text("Returning %")');
  await page.waitForSelector('#roster-table th[aria-sort="descending"]:has-text("Returning %")');
  await page.waitForTimeout(1200);

  await open('/teams/compare');
  const form = page.locator('#team-compare-form');
  const team = form.locator('select[name="team"]'), season = form.locator('select[name="season"]');
  await team.nth(0).selectOption('61');
  await season.nth(0).selectOption('2022');
  await team.nth(1).selectOption('99');
  await season.nth(1).selectOption('2019');
  await page.waitForTimeout(600);
  await form.locator('button[type="submit"]').click();
  await page.waitForSelector('#team-compare-table');
  await page.locator('#team-compare-table').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);

  await open('/series');
  await page.locator('#team-series-form select[name="team"]').selectOption('61');
  await page.locator('#team-series-form select[name="vs"]').selectOption('333');
  await page.locator('#team-series-form button[type="submit"]').click();
  await page.waitForSelector('#team-series-lead');
  await page.waitForTimeout(1500);

  await open('/team/61/history');
  await page.locator('#history-postseason').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
