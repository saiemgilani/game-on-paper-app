// The game finder, every league ('game-finder', ACC-2026-0355): the NFL's empty form, a 300-yard passing search over 2024 from
// the form, then the same search as the Coach unit (passing yards are a team key too, so the threshold carries over), and the NBA's 40-point
// Finals games (the round filter; until its Data API is deployed the page says so). The
// evidence build forces every 'preview' flag on except 'gop-plus', so the page is not behind the Plus card here. The results
// are sdv-db's /v1/nfl/game_finder (sdv-db #372).
export default async (page, base) => {
  await page.goto(base + '/nfl/games/find', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!(await page.locator('#game-finder-form').count())) throw new Error('expected the finder form');
  await page.waitForTimeout(1500);
  await page.locator('#game-finder-pass_yds').fill('300');
  await page.locator('#game-finder-from').selectOption({ label: '2024' });
  await page.locator('#game-finder-to').selectOption({ label: '2024' });
  await Promise.all([page.waitForURL(/pass_yds=300/, { timeout: 60_000 }), page.locator('#game-finder-form button[type=submit]').click()]);
  await page.waitForLoadState('networkidle', { timeout: 60_000 });
  if ((await page.locator('#game-finder-table tbody tr').count()) < 1) throw new Error('no 300-yard passing games in 2024');
  await page.waitForTimeout(1500);
  await page.locator('#game-finder-unit').selectOption('coach');
  await Promise.all([page.waitForURL(/unit=coach/, { timeout: 60_000 }), page.locator('#game-finder-form button[type=submit]').click()]);
  await page.waitForLoadState('networkidle', { timeout: 60_000 });
  if ((await page.locator('#game-finder-counts tbody tr').count()) < 1) throw new Error('no coach counts');
  await page.waitForTimeout(2000);
  await page.goto(base + '/nba/games/find', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('#game-finder-pts').fill('40');
  await page.locator('#game-finder-from').selectOption('2004');
  await page.locator('#game-finder-type').selectOption('finals');
  await Promise.all([page.waitForURL(/type=finals/, { timeout: 60_000 }), page.locator('#game-finder-form button[type=submit]').click()]);
  await page.waitForLoadState('networkidle', { timeout: 60_000 });
  if (!(await page.locator('#game-finder-table tbody tr, #game-finder-no-rounds').count())) throw new Error('no 40-point Finals games');
  await page.waitForTimeout(2000);
};
