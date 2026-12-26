// NCAA tournament history ('bball-ncaa-history'), men's college. The evidence build forces every 'preview' flag on. Open the newest bracket from the
// tournaments page, pick 2016 from the menu, then a champion's season from the table of title games.
export default async (page, base) => {
  await page.goto(base + '/mbb/tournaments', { waitUntil: 'networkidle', timeout: 90_000 });
  await Promise.all([page.waitForURL((u) => u.pathname === '/mbb/tournaments/ncaa', { timeout: 90_000 }), page.getByRole('link', { name: 'NCAA tournament brackets by season' }).click()]);
  await page.locator('#ncaa-champion').waitFor();
  if ((await page.locator('[data-ncaa-game]').count()) !== 63) throw new Error('expected 63 games');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/season=2016/, { timeout: 90_000 }), page.locator('#ncaa-season').selectOption({ label: '2016' })]);
  await page.locator('#ncaa-champion').filter({ hasText: 'Villanova won the title, 77-74 over North Carolina' }).waitFor();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/season=1985/, { timeout: 90_000 }), page.locator('[data-final="1985"] th a').click()]);
  await page.locator('#ncaa-champion').filter({ hasText: 'No. 8 seed Villanova won the title, 66-64 over Georgetown' }).waitFor();
  await page.waitForTimeout(1500);
};
