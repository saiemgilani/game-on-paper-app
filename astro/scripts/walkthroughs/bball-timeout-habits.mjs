// Timeout habits (ACC-2026-0538), behind 'bball-timeout-habits': sort the teams by the first timeout, open the coaches, then an
// older season. Pass WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/teams/timeouts', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const settled = async () => { await page.waitForSelector('#timeout-habits-table', { timeout: 30_000 }); await page.waitForTimeout(1500); };
  await settled();
  await Promise.all([page.waitForURL(/sort=first/, { timeout: 60_000 }), page.click('#timeout-habits-table thead a:text-is("First at")')]);
  await settled();
  await Promise.all([page.waitForURL(/view=coaches/, { timeout: 60_000 }), page.click('#timeout-habits .nav-link:text-is("Coaches")')]);
  await settled();
  await Promise.all([page.waitForURL(/season=2011/, { timeout: 60_000 }), page.selectOption('#timeout-habits-season', { label: '2010-11' })]);
  await settled();
};
