// Players by position ('cfb-player-lists'): the quarterback list, one conference of it, then the linebackers.
export default async (page, base) => {
  await page.goto(base + '/players/positions/qb?season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('#player-list').waitFor();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/conference=/), page.locator('#list-conference').selectOption({ index: 1 })]);
  await page.locator('#player-list').waitFor();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/positions\/lb/), page.locator('#list-position').selectOption({ label: 'Linebackers' })]);
  await page.locator('#player-list').waitFor();
  await page.waitForTimeout(1500);
};
