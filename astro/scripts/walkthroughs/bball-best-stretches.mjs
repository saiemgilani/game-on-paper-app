// Best stretches (ACC-2026-0471), behind 'bball-best-stretches': two-season stretches, then the 2000s only. Pass WALKTHROUGH_COOKIE
// (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/players/stretches', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const settled = async (table) => { await page.waitForSelector(table, { timeout: 30_000 }); await page.waitForTimeout(1500); };
  await settled('#best-stretches-table');
  await Promise.all([page.waitForURL(/seasons=2/, { timeout: 60_000 }), page.click('#best-stretches .nav-link[aria-label="2 seasons"]')]);
  await settled('#best-stretches-table');
  await Promise.all([page.waitForURL(/decade=2000/, { timeout: 60_000 }), page.selectOption('#best-stretches-decade', { label: 'Ended in the 2000s' })]);
  await settled('#best-stretches-table');
};
