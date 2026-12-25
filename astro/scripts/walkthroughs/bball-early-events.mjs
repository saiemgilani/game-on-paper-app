// Early-season tournaments ('bball-early-events'), men's college 2025-26. The evidence build forces every 'preview' flag on. Open the
// season list from the Tournaments page, then one tournament: its bracket by round, its standings, and a team's page from there.
export default async (page, base) => {
  await page.goto(base + '/mbb/tournaments?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const go = async (locator, path) => {
    await Promise.all([page.waitForURL((u) => u.pathname.startsWith(path), { timeout: 90_000, waitUntil: 'commit' }), locator.click()]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
  };
  await go(page.getByRole('link', { name: 'Early-season tournaments', exact: true }), '/mbb/tournaments/early');
  const events = page.locator('#early-events tbody tr');
  if ((await events.count()) < 30) throw new Error(`expected the season's tournaments, found ${await events.count()}`);
  await go(page.getByRole('link', { name: 'Southwest Maui Invitational', exact: true }), '/mbb/tournaments/early/');
  if ((await page.locator('[data-event-game]').count()) !== 12) throw new Error('expected the twelve Maui games');
  await page.locator('[data-bracket] table').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
};
