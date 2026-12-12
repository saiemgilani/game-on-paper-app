// USAGE-LB ('usage-leaderboard'): from the 2025 rushing board, follow the "Usage board" link to the season Usage board
// (sorted by touch share), then re-sort it by target share with the Metric select. The evidence build forces every
// 'preview' flag on, so the link and the board render.
export default async (page, base) => {
  await page.goto(base + '/year/2025/players/rushing', { waitUntil: 'networkidle', timeout: 90_000 });
  const link = page.locator('[data-flag="usage-leaderboard"] a', { hasText: 'Usage board' });
  if ((await link.count()) !== 1) throw new Error(`expected one Usage board link, found ${await link.count()}`);
  await Promise.all([page.waitForURL(/\/year\/2025\/players\/usage$/, { timeout: 60_000 }), link.click()]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('#usage-board tbody tr').count()) < 10) throw new Error('the Usage board has fewer than 10 rows');
  await page.waitForTimeout(2000);
  await Promise.all([page.waitForURL(/sort=target_share/, { timeout: 60_000 }), page.locator('select[aria-label="Metric"]').selectOption({ label: 'Target Share' })]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
};
