// Record vs. margin and What changed ('bball-team-trend'): the Celtics' 2025-26 page scrolled to the board, then the
// rotation's starting-five split with the season's fives opened; then Duke's board switched from the ACC to Division I.
export default async (page, base) => {
  await page.goto(base + '/nba/team/1610612738?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const board = page.locator('#trend');
  if (await board.count()) await board.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  const split = page.locator('#five-split');
  if (await split.count()) {
    await split.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    const runs = page.locator('#five-split-runs summary');
    if (await runs.count()) await runs.click();
    await page.waitForTimeout(2000);
  }
  await page.goto(base + '/mbb/team/150?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  if (await board.count()) {
    await board.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    const pick = page.locator('#trend-scope');
    if (await pick.count()) {
      await Promise.all([page.waitForURL(/trend=d1/, { timeout: 90_000 }), pick.selectOption({ index: 1 })]);
      await page.locator('#trend').scrollIntoViewIfNeeded();
    }
    await page.waitForTimeout(2500);
  }
};
