// The game finder's sort ('game-finder') in the NBA. The evidence build forces every 'preview' flag on. Ask for the highest
// scoring games, then the lowest among players with 30 minutes: the points column runs the way that was asked.
export default async (page, base) => {
  await page.goto(base + '/nba/games/find', { waitUntil: 'networkidle', timeout: 90_000 });
  const find = async (sort, min) => {
    await page.locator('#game-finder-sort').selectOption(sort);
    if (min) await page.locator('#game-finder-min').fill(min);
    await page.waitForTimeout(800);
    await Promise.all([page.waitForURL((u) => u.searchParams.get('sort') === sort, { timeout: 90_000, waitUntil: 'commit' }), page.getByRole('button', { name: 'Find games' }).click()]);
    await page.waitForLoadState('networkidle');
    const head = await page.locator('#game-finder-table thead th').allInnerTexts();
    const at = head.findIndex((t) => t.trim() === 'PTS') + 1;
    const points = (await page.locator(`#game-finder-table tbody tr > :nth-child(${at})`).allInnerTexts()).map(Number);
    await page.locator('#game-finder-games').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    if (points.length < 10) throw new Error(`expected a list of games for ${sort}, found ${points.length}`);
    return points;
  };
  const high = await find('pts');
  if (high.some((p, i) => i > 0 && p > high[i - 1])) throw new Error('the highest games are not in order');
  const low = await find('pts-low', '30');
  if (low.some((p, i) => i > 0 && p < low[i - 1]) || low[0] >= high[0]) throw new Error('the lowest games are not in order');
};
