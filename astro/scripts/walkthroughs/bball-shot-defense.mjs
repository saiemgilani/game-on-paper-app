// Shot defense (ACC-2026-0257), behind 'bball-shot-defense': centers only, sort by rim shots, then an older season. Pass WALKTHROUGH_COOKIE
// (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/players/shot-defense', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const settled = async (table) => { await page.waitForSelector(table, { timeout: 30_000 }); await page.waitForTimeout(1500); };
  await settled('#shot-defense-table');
  await Promise.all([page.waitForURL(/pos=C/, { timeout: 60_000 }), page.selectOption('#shot-defense-pos', { label: 'Centers' })]);
  await settled('#shot-defense-table');
  await Promise.all([page.waitForURL(/sort=rim(&|$)/, { timeout: 60_000 }), page.click('#shot-defense-table thead a:text-is("Rim shots")')]);
  await settled('#shot-defense-table');
  await Promise.all([page.waitForURL(/season=2016/, { timeout: 60_000 }), page.selectOption('#shot-defense-season', { label: '2015-16' })]);
  await settled('#shot-defense-table');
};
