// The player box for the minutes the reader picks (ACC-2026-0227), behind 'bball-minutes-box': on an NBA final, start it at the fourth quarter,
// then go back to the whole game. Pass WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/game/401909279', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  await page.waitForSelector('#minutes-from', { timeout: 30_000 });
  await page.locator('#minutes').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  const starts = await page.$$eval('#minutes-from option', (all) => all.map((o) => o.value));
  await page.selectOption('#minutes-from', starts[Math.floor(starts.length * 0.75)]);
  await page.waitForTimeout(1800);
  await page.selectOption('#minutes-from', starts[0]);
  await page.waitForTimeout(1500);
};
