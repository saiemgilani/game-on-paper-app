// Multi-year impact, behind 'bball-multi-year-impact': all seasons, the best defenders, only this season's players, then the next page. Pass
// WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/players/multi-year', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const settled = async () => { await page.waitForSelector('#multi-year-table', { timeout: 30_000 }); await page.waitForTimeout(1500); };
  await settled();
  await Promise.all([page.waitForURL(/window=all/, { timeout: 60_000 }), page.click('#multi-year .nav-link[aria-label="All seasons"]')]);
  await settled();
  await Promise.all([page.waitForURL(/sort=defense/, { timeout: 60_000 }), page.click('#multi-year-table thead a:text-is("Defense")')]);
  await settled();
  await Promise.all([page.waitForURL(/active=1/, { timeout: 60_000 }), page.selectOption('#multi-year-active', { index: 1 })]);
  await settled();
  await Promise.all([page.waitForURL(/page=2/, { timeout: 60_000 }), page.click('#multi-year-pages a[rel="next"]')]);
  await settled();
};
