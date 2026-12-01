// The model prediction tracker ('prediction-tracker', preview): open the college page, pick the season with the form,
// then scroll the totals, the calibration chart, the weeks and the games; then the NFL twin.
export default async (page, base) => {
  await page.goto(base + '/predictions', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForSelector('#prediction-tracker');
  const season = await page.locator('#pt-season option').first().getAttribute('value');
  await page.selectOption('#pt-season', season);
  await Promise.all([page.waitForURL(new RegExp(`season=${season}`)), page.click('#prediction-tracker form button[type=submit]')]);
  await page.waitForTimeout(1000);
  for (const id of ['prediction-summary', 'prediction-calibration', 'prediction-weeks', 'prediction-games', 'prediction-empty']) {
    const el = page.locator(`#${id}`);
    if (await el.count()) { await el.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); }
  }
  await page.goto(base + '/nfl/predictions', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(2000);
};
