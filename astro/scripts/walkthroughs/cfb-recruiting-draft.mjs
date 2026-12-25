// Recruiting and the draft ('cfb-draft-pipeline', 'cfb-talent-results', 'cfb-high-schools', 'cfb-honors'): one college's picks, coaches
// against their talent, a high school found by name, and one school's awards.
export default async (page, base) => {
  const open = async (path) => {
    await page.goto(base + path, { waitUntil: 'networkidle', timeout: 90_000 });
    await page.waitForTimeout(1200);
  };
  const choose = async (select, text, url) => {
    const value = await page.locator(`${select} option`, { hasText: text }).first().getAttribute('value');
    await Promise.all([page.waitForURL(url), page.locator(select).selectOption({ value })]);
    await page.waitForTimeout(1200);
  };

  await open('/draft');
  await page.locator('#draft-schools').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  await choose('#draft-school', /^Ohio State$/, /school=194/);
  await page.locator('#draft-players-title').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);

  await open('/talent?season=2025');
  await Promise.all([page.waitForURL(/view=coach/), page.locator('#talent-views a', { hasText: 'Coaches' }).click()]);
  await page.locator('#coach-talent-table').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);

  await open('/high-schools?season=2025');
  await page.locator('#high-school-search input[name="q"]').fill('Buford');
  await Promise.all([page.waitForURL(/q=Buford/), page.locator('#high-school-search button').click()]);
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/school=/), page.locator('#high-schools a', { hasText: /^Buford$/ }).first().click()]);
  await page.waitForTimeout(1500);

  await open('/honors');
  await choose('#honors-award', /^Consensus All-America$/, /award=/);
  await choose('#honors-school', /^Texas$/, /school=texas/);
  await page.waitForTimeout(1500);
};
