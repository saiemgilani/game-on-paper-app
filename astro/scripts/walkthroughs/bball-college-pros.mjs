// College programs in the NBA (ACC-2026-0465), behind 'bball-college-pros': sort by WAR, count from 2015, open one school. Pass WALKTHROUGH_COOKIE
// (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/mbb/pros', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const settled = async (table) => { await page.waitForSelector(table, { timeout: 30_000 }); await page.waitForTimeout(1500); };
  await settled('#college-pros-table');
  await Promise.all([page.waitForURL(/sort=war/, { timeout: 60_000 }), page.click('#college-pros-table thead a:text-is("WAR")')]);
  await settled('#college-pros-table');
  await Promise.all([page.waitForURL(/from=2015/, { timeout: 60_000 }), page.selectOption('#college-pros-from', { label: 'Classes since 2015' })]);
  await settled('#college-pros-table');
  await Promise.all([page.waitForURL(/school=96/, { timeout: 60_000 }), page.click('#college-pros-table tr[data-school="96"] th a')]);
  await settled('#college-pros-players');
};
