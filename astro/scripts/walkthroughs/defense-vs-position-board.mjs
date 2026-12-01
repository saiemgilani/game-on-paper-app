// From the 2026 Net board, pick "Position Defense" in the category dropdown (TFD-2g, the 'cfb-defense-vs-position'
// flag) and land on the board sorted by QB EPA/Play allowed. Re-sort by TE EPA/Play, then by WR Yards/Target (least
// allowed first each time). The evidence build forces every 'preview' flag on, so the option renders.
export default async (page, base) => {
  await page.goto(base + '/year/2026/teams', { waitUntil: 'networkidle', timeout: 90_000 });
  // the dropdown is a client:idle island; a change before it hydrates does nothing
  const selects = () => page.locator('astro-island:not([ssr]) form select');
  await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForTimeout(1500);
  const category = selects().nth(1);
  if ((await category.locator('option[value="position-defense"]').count()) !== 1) throw new Error('no Position Defense option in the category dropdown');
  await Promise.all([page.waitForURL(/\/year\/2026\/teams\/position-defense\?sort=qb_epa_per_play_allowed/, { timeout: 60_000 }), category.selectOption('position-defense')]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('th', { hasText: 'TE EPA/Play' }).count()) < 1) throw new Error('the board has no TE EPA/Play column');
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -1200);
  for (const metric of ['te_epa_per_play_allowed', 'wr_yards_per_target_allowed']) {
    await selects().first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(new RegExp(`sort=${metric}`), { timeout: 60_000 }), selects().nth(2).selectOption(metric)]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(2000);
  }
};
