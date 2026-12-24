// The conference board ('bball-conferences'), men's college 2025-26. The evidence build forces every 'preview' flag on. Open
// one conference from the board: its standings show above the same board.
export default async (page, base) => {
  await page.goto(base + '/mbb/conferences?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const board = page.locator('#conference-board tbody tr');
  if ((await board.count()) < 25) throw new Error(`expected every conference, found ${await board.count()}`);
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL((u) => u.searchParams.has('conference'), { timeout: 90_000, waitUntil: 'commit' }), board.first().locator('a').click()]);
  await page.waitForLoadState('networkidle');
  const teams = page.locator('#conference-standings tbody tr');
  if ((await teams.count()) < 7) throw new Error('expected the conference standings');
  await page.waitForTimeout(2500);
};
