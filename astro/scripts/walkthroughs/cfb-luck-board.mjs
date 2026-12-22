// From the 2025 Net board, pick "Luck" in the category dropdown (S10, the 'cfb-luck' flag): the board opens on Own Fumbles
// Recovered. Re-sort by Opp FG%, then switch to 2004, a season with the thin-fumble note. The evidence build forces every
// 'preview' flag on.
export default async (page, base) => {
  // the dropdowns are a client:idle island; a change before it hydrates does nothing
  const selects = async () => {
    const s = page.locator('astro-island:not([ssr]) form select');
    await s.first().waitFor({ state: 'attached', timeout: 30_000 });
    await page.waitForTimeout(1500);
    return s;
  };
  await page.goto(base + '/year/2025/teams', { waitUntil: 'networkidle', timeout: 90_000 });
  const category = (await selects()).nth(1);
  if ((await category.locator('option[value="luck"]').count()) !== 1) throw new Error('no Luck option in the category dropdown');
  await Promise.all([page.waitForURL(/\/year\/2025\/teams\/luck/, { timeout: 60_000 }), category.selectOption('luck')]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('th', { hasText: 'Opp Fumbles Recovered' }).count()) < 1) throw new Error('the board has no Opp Fumbles Recovered column');
  if ((await page.getByText('Closer to coin flips than skill').count()) < 1) throw new Error('the board has no luck note');
  const rankings = page.getByRole('region', { name: 'Team rankings' });
  await rankings.waitFor();
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) {
    throw new Error('The Luck table overflows the page');
  }
  if (await rankings.locator('tbody tr').count() < 136) throw new Error('Expected all 2025 teams');
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -1200);
  await Promise.all([page.waitForURL(/sort=luck_opp_fg_pct_def/, { timeout: 60_000 }), (await selects()).nth(2).selectOption('luck_opp_fg_pct_def')]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/\/year\/2004\/teams\/luck/, { timeout: 60_000 }), (await selects()).first().selectOption('2004')]);
  await page.waitForLoadState('networkidle');
  if ((await page.getByText('misses some lost fumbles').count()) < 1) throw new Error('2004 has no thin-fumble note');
  await page.waitForTimeout(2000);
};
