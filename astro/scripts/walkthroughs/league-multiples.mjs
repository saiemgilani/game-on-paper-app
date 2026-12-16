// League small multiples (S11, 'league-multiples'): the SEC's 16 charts, one enlarged against the median by keyboard, the
// flipped defense axis, the net view, then an NFL division. Each select is a link. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  const charts = page.locator('#multiples-grid button');
  const pick = async (id, label, url) => {
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.locator(id).selectOption({ label })]);
    await charts.first().waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(1500);
  };
  const enlarge = async (n) => {
    await charts.nth(n).focus();
    await page.keyboard.press('Enter');
    await page.locator('dialog[open] canvas').waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(2000);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
  };
  await page.goto(base + '/charts/league?season=2025&conference=sec', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await charts.count()) !== 16) throw new Error('expected 16 SEC charts');
  await page.waitForTimeout(1500);
  await enlarge(0);
  await pick('#multiples-metric', 'Def EPA/Play', /metric=def/);
  await enlarge(0);
  await pick('#multiples-metric', 'Net EPA/Play', /metric=margin/);
  await pick('#multiples-conference', 'Big Ten', /conference=big-ten/);
  await page.goto(base + '/nfl/charts/league?season=2025&conference=afc', { waitUntil: 'networkidle', timeout: 90_000 });
  await pick('#multiples-conference', 'NFC South', /conference=nfc-south/);
  await enlarge(1);
};
