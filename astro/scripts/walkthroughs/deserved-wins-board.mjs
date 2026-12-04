// From the 2026 Net board, pick "Deserved Wins" in the category dropdown (CFBE-5g, the 'cfb-deserved-wins' flag) and
// land on the board sorted by Wins Over Deserved, luckiest first. Re-sort by Luck Z-Score, then switch the season to
// 2025 (a holdout season, so the span line changes). The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/year/2026/teams', { waitUntil: 'networkidle', timeout: 90_000 });
  // the dropdown is a client:idle island; a change before it hydrates does nothing
  const selects = () => page.locator('astro-island:not([ssr]) form select');
  await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  const category = selects().nth(1);
  if ((await category.locator('option[value="deserved-wins"]').count()) !== 1) throw new Error('no Deserved Wins option in the category dropdown');
  await Promise.all([page.waitForURL(/\/year\/2026\/teams\/deserved-wins\?sort=luck_wins/, { timeout: 60_000 }), category.selectOption('deserved-wins')]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('th', { hasText: 'Wins Over Deserved' }).count()) < 1) throw new Error('the board has no Wins Over Deserved column');
  if ((await page.locator('th').filter({ hasText: /^\s*Wins\s*$/ }).count()) < 1) throw new Error('the board has no Wins column');
  if ((await page.getByText('Deserved wins are a model estimate.').count()) < 1) throw new Error('the board has no model-estimate span line');
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -1200);
  await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/sort=luck_z/, { timeout: 60_000 }), selects().nth(2).selectOption('luck_z')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
  await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\/year\/2025\/teams\/deserved-wins/, { timeout: 60_000 }), selects().first().selectOption('2025')]);
  await page.waitForLoadState('networkidle');
  if ((await page.getByText('Holdout season').count()) < 1) throw new Error('2025 is not labelled a holdout season');
  await page.waitForTimeout(2000);
};
