// The season finders ('season-finder-v2' and 'team-season-finder'; the evidence build forces every 'preview' flag on): ask
// Season Finder for 4,000-yard passers with 8 interceptions or fewer, sort by season, then ask Team Season Finder for NFL
// offenses with a 48% success rate and open an example link.
const submit = async (page, url) => {
  await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.click('#season-finder-form button[type="submit"]')]);
  await page.waitForLoadState('networkidle');
};
const cells = (page) => page.locator('#season-finder-table tbody tr');
export default async (page, base) => {
  await page.goto(base + '/search/seasons', { waitUntil: 'networkidle', timeout: 90_000 });
  if (await cells(page).count()) throw new Error('the empty form rendered results');
  await page.waitForTimeout(1000);
  await page.selectOption('select[name="stat1"]', 'pass_yards');
  await page.fill('input[name="val1"]', '4000');
  await page.selectOption('select[name="stat2"]', 'pass_int');
  await page.selectOption('select[name="op2"]', 'max');
  await page.fill('input[name="val2"]', '8');
  await page.waitForTimeout(800);
  await submit(page, /val1=4000/);
  const found = await cells(page).count();
  if (!found) throw new Error('no results for the example query');
  await page.locator('#season-finder-summary').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  await Promise.all([page.waitForURL(/sort=season/, { timeout: 60_000 }), page.locator('#season-finder-table thead a', { hasText: 'Season' }).first().click()]);
  await page.waitForLoadState('networkidle');
  if ((await cells(page).count()) !== found) throw new Error('sorting changed how many seasons match');
  await page.waitForTimeout(1500);

  await page.goto(base + '/nfl/search/team-seasons', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.selectOption('select[name="stat1"]', 'off_success');
  await page.fill('input[name="val1"]', '48');
  await submit(page, /val1=48/);
  if (!(await cells(page).count())) throw new Error('no NFL team season at 48%');
  await page.waitForTimeout(2000);
  await page.click('#season-finder-clear');
  await page.waitForLoadState('networkidle');
  await page.locator('#season-finder-start a').first().click();
  await page.waitForLoadState('networkidle');
  if (!(await cells(page).count())) throw new Error('an example link found nothing');
  await page.waitForTimeout(2000);
};
