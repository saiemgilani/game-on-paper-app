// Blended player rating ('bball-blended-rating'), men's then women's college. The evidence build forces every 'preview' flag on. Pick the freshmen,
// sort by defense, then look at one team, then the women's page.
export default async (page, base) => {
  await page.goto(base + '/mbb/players/rating', { waitUntil: 'networkidle', timeout: 90_000 });
  const rows = page.locator('#blended-rating tbody tr');
  if ((await rows.count()) !== 100) throw new Error(`expected the top 100 players, found ${await rows.count()}`);
  const go = async (act, query) => {
    await Promise.all([page.waitForURL((u) => u.search.includes(query), { timeout: 90_000, waitUntil: 'commit' }), act()]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
  };
  await go(() => page.locator('#rating-class').selectOption({ label: 'Freshmen' }), 'class=fr');
  await go(() => page.getByRole('link', { name: 'Defense', exact: true }).click(), 'sort=defense');
  await go(() => page.locator('#rating-class').selectOption({ label: 'All classes' }), 'sort=defense');
  await go(() => page.locator('#rating-team').selectOption({ label: 'Houston Cougars' }), 'team=248');
  if (!(await rows.count())) throw new Error('expected rated Houston players');
  await page.goto(base + '/wbb/players/rating', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await rows.count()) !== 100) throw new Error(`expected the top 100 women, found ${await rows.count()}`);
  await go(() => page.locator('#rating-class').selectOption({ label: 'Freshmen' }), 'class=fr');
};
