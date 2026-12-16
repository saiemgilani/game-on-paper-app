// The Form page (S1, 'form'): the season's hottest passers, Most Improved with its drops divider, a longer window, then
// the NFL's offenses. Each select is a link. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  const pick = async (id, label, url) => {
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.locator(id).selectOption({ label })]);
    await page.locator('#form-table').waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(1500);
  };
  await page.goto(base + '/year/2025/form', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#form-table tbody tr').count()) !== 25) throw new Error('expected the 25 hottest');
  await page.waitForTimeout(1500);
  await pick('#form-view', 'Most Improved', /view=improved/);
  await page.locator('.form-drops-divider').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await pick('#form-window', 'Last 300 vs Career', /window=300-career/);
  await page.goto(base + '/nfl/year/2025/form', { waitUntil: 'networkidle', timeout: 90_000 });
  await pick('#form-unit', 'Team Plays', /unit=play/);
  await pick('#form-view', 'Coldest', /view=coldest/);
};
