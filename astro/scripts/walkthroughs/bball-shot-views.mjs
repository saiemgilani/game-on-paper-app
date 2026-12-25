// The shot charts' shared controls (ACC-2026-0531) on the Nets' 2025-26 page: hexes, zones, density, makes and misses,
// then bigger squares against the full season, garbage time out, and the top-10 opponents.
// Behind the 'nba' and 'bball-shot-views' preview flags: pass WALKTHROUGH_COOKIE (see README.md) or run against a tree
// with the flags forced on.
const TEAM = '/nba/team/1610612751?season=2026';

export default async (page, base) => {
  const res = await page.goto(base + TEAM, { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto ${TEAM} failed: status ${res ? res.status() : '(no response)'}`);
  const bar = page.locator('[data-shot-views]').first();
  await page.waitForSelector('#nba-hex svg g path', { timeout: 30_000 });
  await bar.evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - 70 }));
  await page.waitForTimeout(1200);
  for (const view of ['Hexes', 'Zones', 'Density', 'Makes and misses', 'Squares']) {
    await bar.getByRole('button', { name: view, exact: true }).click();
    await page.waitForTimeout(1300);
  }
  const pick = async (label, value) => {
    const menu = bar.getByLabel(label, { exact: true });
    // a league-season without the read behind a filter has no menu for it
    if (await menu.count() === 0) return;
    await menu.selectOption(value);
    await page.waitForTimeout(1300);
  };
  await pick('Bin size', 'medium');
  await pick('Compare with', 'season');
  await pick('Garbage time', 'out');
  await pick('Opponent rank', 'net-1-10');
  await bar.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.waitForTimeout(1000);
};
