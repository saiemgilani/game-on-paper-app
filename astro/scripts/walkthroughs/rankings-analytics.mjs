// Rankings analytics (S10, 'rankings-analytics'): the free poll table back to a past season and week, the Movement chart
// five places at a time and for one team, Volatility, GoP vs Polls a few weeks back and the free table its CFP column links
// to, then the NFL's GoP Power Rankings. Each select is a link. The
// evidence build forces every 'preview' flag on, Plus included, so a viewer without Plus records the teasers: the selects a
// teaser disables are skipped.
export default async (page, base) => {
  const pick = async (id, option, url, shown) => {
    const select = page.locator(id);
    if (await select.isDisabled()) return;
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), select.selectOption(option)]);
    await page.locator(shown).first().waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(1500);
  };
  await page.goto(base + '/rankings?poll=ap', { waitUntil: 'networkidle', timeout: 90_000 });
  await pick('#rankings-season', { label: '2025' }, /season=2025/, '#rankings-poll-table');
  await pick('#rankings-week', { label: 'Week 9' }, /week=9/, '#rankings-poll-table');
  if ((await page.locator('#rankings-poll-table tbody tr').count()) !== 25) throw new Error('expected the 25 teams of the 2025 Week 9 AP Poll');
  await pick('#rankings-view', { index: 1 }, /view=movement/, 'astro-island canvas');
  await pick('#rankings-show', { label: 'Nos. 6 to 10' }, /show=6-10/, 'astro-island canvas');
  await pick('#rankings-show', { label: 'Indiana' }, /show=84/, 'astro-island canvas');
  await page.locator('#movement-table summary').click();
  await page.waitForTimeout(1500);
  await pick('#rankings-view', { index: 2 }, /view=volatility/, '#rankings-volatility');
  await pick('#rankings-view', { index: 3 }, /view=gop/, '#rankings-gop');
  await pick('#rankings-week', { label: 'Week 12' }, /week=12/, '#rankings-gop');
  await Promise.all([page.waitForURL(/poll=cfp&season=2025&week=12/, { timeout: 60_000 }), page.locator('#rankings-gop thead a', { hasText: 'CFP' }).click()]);
  await page.locator('#rankings-poll-table').waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1500);
  await page.goto(base + '/nfl/rankings?season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#power-rankings tbody tr').count()) < 5) throw new Error('expected the power rankings');
  await pick('#power-week', { label: 'Week 10' }, /week=10/, '#power-rankings');
};
