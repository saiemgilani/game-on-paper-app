// From the 2026 Net board, pick "Drive Efficiency" in the category dropdown (CFBE-1g, the 'cfb-drive-efficiency'
// flag) and land on the drive board sorted by Net Adj EPA/Drive. Re-sort by Def Pts/Drive (lowest first), then by
// Opp Defenses Faced (toughest first). The evidence build forces every 'preview' flag on, so the option renders.
export default async (page, base) => {
  await page.goto(base + '/year/2026/teams', { waitUntil: 'networkidle', timeout: 90_000 });
  // the dropdown is a client:idle island; a change before it hydrates does nothing
  const selects = () => page.locator('astro-island:not([ssr]) form select');
  await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  const category = selects().nth(1);
  if ((await category.locator('option[value="drive-efficiency"]').count()) !== 1) throw new Error('no Drive Efficiency option in the category dropdown');
  await Promise.all([page.waitForURL(/\/year\/2026\/teams\/drive-efficiency\?sort=fei_net/, { timeout: 60_000 }), category.selectOption('drive-efficiency')]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('th', { hasText: 'Net Adj EPA/Drive' }).count()) < 1) throw new Error('the drive board has no Net Adj EPA/Drive column');
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -1200);
  for (const [metric, re] of [['pts_per_drive_def', /sort=pts_per_drive_def/], ['def_strength_faced', /sort=def_strength_faced/]]) {
    await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(re, { timeout: 60_000 }), selects().nth(2).selectOption(metric)]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(2000);
  }
};
