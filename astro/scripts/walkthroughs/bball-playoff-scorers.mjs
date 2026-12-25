// Playoff scorers ('bball-playoff-scorers'), NBA. The evidence build forces every 'preview' flag on. Open the 2026 board from the playoff
// series page, sort it by points added, then switch to the three-year windows, sort those by shooting, and go back to an older stretch.
export default async (page, base) => {
  await page.goto(base + '/nba/series?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const go = async (act, has) => {
    await Promise.all([page.waitForURL((u) => u.pathname === '/nba/series/scorers' && has(u.searchParams), { timeout: 90_000, waitUntil: 'commit' }), act()]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
  };
  const rows = page.locator('#playoff-scorers-table tbody tr');
  await go(() => page.getByRole('link', { name: '2026 playoff scorers', exact: true }).click(), (q) => q.get('season') === '2026');
  if ((await rows.count()) !== 100) throw new Error(`expected the top 100 scorers, found ${await rows.count()}`);
  await go(() => page.getByRole('link', { name: 'Added', exact: true }).click(), (q) => q.get('sort') === 'added');
  await go(() => page.getByRole('link', { name: 'Three years', exact: true }).click(), (q) => q.get('view') === 'windows');
  await go(() => page.getByRole('link', { name: 'Shooting', exact: true }).click(), (q) => q.get('sort') === 'edge');
  await go(() => page.locator('#scorers-season').selectOption({ label: '2014 to 2016' }), (q) => q.get('season') === '2016');
  if ((await rows.count()) < 50) throw new Error(`expected the 2014 to 2016 players, found ${await rows.count()}`);
  await page.waitForTimeout(1500);
};
