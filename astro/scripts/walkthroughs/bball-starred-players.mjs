// Starred players ('bball-starred-players') on the NBA player list. The evidence build forces every 'preview' flag on. Star
// two players, show the starred ones only, then open one: their page's star is already on.
export default async (page, base) => {
  await page.goto(base + '/nba/players?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const rows = page.locator('#nba-players tbody tr:visible');
  const all = await rows.count();
  if (all < 3) throw new Error(`expected a player list, found ${all} rows`);
  for (const i of [0, 2]) { await rows.nth(i).locator('[data-star]').click(); await page.waitForTimeout(600); }
  const only = page.locator('[data-stars-only]');
  await only.click();
  await page.waitForTimeout(1200);
  if ((await rows.count()) !== 2) throw new Error(`Starred only shows ${await rows.count()} rows, not the 2 starred`);
  await rows.first().locator('a').click();
  const star = page.locator('button[data-star]');
  await star.waitFor({ state: 'visible', timeout: 60_000 });
  await star.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  if ((await star.getAttribute('aria-pressed')) !== 'true') throw new Error("the player page's star is not on");
};
