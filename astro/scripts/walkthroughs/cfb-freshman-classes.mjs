// Freshman classes ('cfb-freshman-classes'): a state from the map, a position, one team, and the teams in another order.
export default async (page, base) => {
  const choose = async (select, text, url) => {
    const value = await page.locator(`${select} option`, { hasText: text }).first().getAttribute('value');
    await Promise.all([page.waitForURL(url), page.locator(select).selectOption({ value })]);
    await page.waitForTimeout(1500);
  };

  await page.goto(`${base}/recruiting`, { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/state=GA/), page.locator('#freshman-map a[data-state="GA"]').click()]);
  await page.locator('#freshman-teams-title').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await choose('#freshman-state', /^All States$/, (u) => !u.searchParams.has('state'));
  await choose('#freshman-position', /^QB$/, /group=QB/);
  await choose('#freshman-position', /^All Positions$/, (u) => !u.searchParams.has('group'));
  await choose('#freshman-team', /^Ohio State$/, /team=194/);
  await Promise.all([page.waitForURL(/sort=home/), page.locator('#freshman-teams th a', { hasText: 'In state' }).click()]);
  await page.waitForTimeout(1500);
};
