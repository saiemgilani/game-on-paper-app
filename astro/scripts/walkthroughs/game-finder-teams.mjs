// The game finder's Team and Opponent selects (ACC-2026-0355): Alabama's 100-yard passing games against Auburn in 2024,
// picked from the form. One season keeps the query inside a lower-tier key's time budget (ten seasons timed out in CI).
// A pick alone runs no search, so the passing threshold rides along. The evidence build forces every 'preview' flag on
// except 'gop-plus'.
export default async (page, base) => {
  await page.goto(base + '/games/find', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!(await page.locator('#game-finder-team').count())) throw new Error('expected the Team select');
  await page.waitForTimeout(1500);
  await page.locator('#game-finder-pass_yds').fill('100');
  await page.locator('#game-finder-from').selectOption({ label: '2024' });
  await page.locator('#game-finder-to').selectOption({ label: '2024' });
  await page.locator('#game-finder-team').selectOption('333');
  await page.locator('#game-finder-opp').selectOption('2');
  await Promise.all([page.waitForURL(/opp=2/, { timeout: 60_000 }), page.locator('#game-finder-form button[type=submit]').click()]);
  await page.waitForLoadState('networkidle', { timeout: 60_000 });
  if ((await page.locator('#game-finder-table tbody tr').count()) < 1) throw new Error('no Alabama-Auburn games');
  await page.waitForTimeout(2000);
};
