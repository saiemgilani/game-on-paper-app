// Player ranks (ACC-2026-0227), behind 'bball-player-rank-table': sort by rebounds, open the shooting view, then keep one
// college conference. Pass WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
const open = async (page, url) => {
  const res = await page.goto(url, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  await page.waitForSelector('#player-ranks-table', { timeout: 30_000 });
  await page.waitForTimeout(1500);
};
export default async (page, base) => {
  await open(page, base + '/nba/players/ranks?season=2026');
  await Promise.all([page.waitForURL(/sort=reb_pg/, { timeout: 60_000 }), page.click('#player-ranks-table thead a:text-is("REB")')]);
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/view=shooting/, { timeout: 60_000 }), page.click('#player-ranks .nav-link:text-is("Shooting")')]);
  await page.waitForTimeout(1500);
  await open(page, base + '/mbb/players/ranks?season=2026');
  await Promise.all([page.waitForURL(/conference=/, { timeout: 60_000 }), page.selectOption('#ranks-conference', { index: 1 })]);
  await page.waitForSelector('#player-ranks-table', { timeout: 30_000 });
  await page.waitForTimeout(1500);
};
