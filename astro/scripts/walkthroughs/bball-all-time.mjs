// Basketball all-time boards ('bball-all-time'; the evidence build forces every 'preview' flag on): open the NBA points
// board, check it shows careers in rank order (or, until the Data API loads player_career_box, says it is unavailable),
// then switch boards by the category select and land on the NBA points-per-game board, and open the WNBA rebounds board.
// A reader without Plus gets the teaser ('plus-teasers'): the first rows and the Plus card, which this accepts.
const board = async (page) => {
  const rows = await page.locator('#bball-all-time tbody tr').count();
  const unavailable = await page.locator('#all-time-unavailable').count();
  if (!rows && !unavailable) throw new Error('neither a board nor the unavailable note rendered');
  return rows;
};

export default async (page, base) => {
  await page.goto(base + '/nba/all-time/players/pts', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('[data-flag="bball-all-time"]').count()) !== 1) throw new Error('the board root did not render');
  if (await board(page)) {
    const pts = (await page.locator('#bball-all-time tbody td[data-stat="pts"]').allTextContents()).map((p) => Number(p.replace(/,/g, '')));
    if (pts.some((p, i) => i > 0 && p > pts[i - 1])) throw new Error(`points not descending: ${pts.join(' ')}`);
  }
  await page.waitForTimeout(2000);
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(1500);
  await page.mouse.wheel(0, -800);
  await Promise.all([
    page.waitForURL(/\/nba\/all-time\/players\/pts_pg$/, { timeout: 60_000 }),
    page.selectOption('#bball-all-time-category', { label: 'Points per Game' }),
  ]);
  await page.waitForLoadState('networkidle');
  if ((await board(page)) && !(await page.locator('#all-time-min-minutes').count())) throw new Error('the rate board does not state its minutes bar');
  await page.waitForTimeout(2000);
  await page.goto(base + '/wnba/all-time/players/reb', { waitUntil: 'networkidle', timeout: 90_000 });
  await board(page);
  await page.waitForTimeout(2000);
};
