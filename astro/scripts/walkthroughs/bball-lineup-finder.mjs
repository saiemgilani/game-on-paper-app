// The lineup finder ('bball-lineup-finder', Boston 2025-26, a finished season): two players picked, their shots with and
// without each other and the grid of pairs, wins only, close games only, another combination's lineups opened. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/nba/lineups/find?team=1610612738&season=2026&players=1628369', { waitUntil: 'networkidle', timeout: 90_000 });
  const combos = page.locator('#finder-combos tbody tr');
  if ((await combos.count()) !== 2) throw new Error(`one player has an on and an off row, not ${await combos.count()}`);
  await page.waitForTimeout(1000);
  const go = async (act) => {
    const from = page.url();
    await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), act()]);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1000);
  };
  await go(() => page.locator('#finder-add').selectOption({ label: 'Jaylen Brown' }));
  if ((await combos.count()) < 3) throw new Error('two players should have at least three combinations');
  for (const id of ['#finder-shots', '#finder-pairs']) {
    await page.locator(id).scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
  }
  if ((await page.locator('#finder-pairs [data-pair]').count()) < 28) throw new Error('eight players make 28 pairs');
  await go(() => page.locator('#finder-result').selectOption({ label: 'Wins' }));
  await go(() => page.locator('#finder-score').selectOption({ label: 'Within 5 points' }));
  await go(() => combos.last().locator('a').click());
  await page.locator('#finder-fives').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
