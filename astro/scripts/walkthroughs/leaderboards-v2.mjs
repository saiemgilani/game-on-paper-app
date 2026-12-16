// Leaderboards v2 ('leaderboards-v2'): the NFL offense board's average row and Plays column, its AFC East filter, then
// All Players on the passing board (the divider and the non-qualifiers under it), then Chart This into the builder.
export default async (page, base) => {
  await page.goto(base + '/nfl/year/2025/teams/offensive?sort=EPAplay_off', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('tr.leaderboard-average').count()) !== 1) throw new Error('expected one average row');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/conference=afc-east/), page.locator('#lb-nfl-filter').selectOption({ label: 'AFC East' })]);
  await page.locator('tr.leaderboard-average').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(1500);
  await page.goto(base + '/nfl/year/2025/players/passing?sort=EPAplay', { waitUntil: 'networkidle', timeout: 90_000 });
  await Promise.all([page.waitForURL(/qualified=all/), page.locator('#lb-qualified').selectOption({ label: 'All Players' })]);
  const divider = page.locator('tr.leaderboard-partial-divider');
  await divider.waitFor({ state: 'visible', timeout: 10_000 });
  await divider.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.goto(base + '/year/2025/teams/offensive?sort=EPAplay_off', { waitUntil: 'networkidle', timeout: 90_000 });
  await Promise.all([page.waitForURL(/charts\/builder/, { timeout: 30_000 }), page.locator('#lb-chart-this').click()]);
  await page.waitForTimeout(2500);
};
