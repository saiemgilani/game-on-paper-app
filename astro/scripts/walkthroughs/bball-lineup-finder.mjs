// The lineup finder ('bball-lineup-finder' and the players as buttons, 'bball-lineup-grid'; Boston 2025-26, a finished season): a second player
// tapped on, then off, then on again, the team's shots with that group, back to the finder, their shots with and
// without each other and the grid of pairs, wins only, close games only, another combination's lineups opened, then its groups of four and of three. The evidence build forces every 'preview' flag on.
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
  const brown = page.locator('#finder-grid [data-player="1627759"]'), group = () => page.locator('#finder-group').innerText();
  const tap = async (state) => {
    await go(() => brown.click());
    if ((await brown.getAttribute('data-state')) !== state) throw new Error(`the tap should leave him ${state}`);
  };
  await tap('on');
  if ((await combos.count()) < 3) throw new Error('two players should have at least three combinations');
  await tap('off');
  if (!/ off (it|the floor)/.test(await group())) throw new Error(`the group should say who is off the floor, not ${await group()}`);
  await tap('none');
  await tap('on');
  const finder = page.url();
  await go(() => page.locator('#finder-group-shots').click());
  if (!/[?&]p=1628369&s=on&p=1627759&s=on/.test(page.url())) throw new Error('the shot chart should open on the same group');
  await page.goto(finder, { waitUntil: 'networkidle', timeout: 90_000 });
  for (const id of ['#finder-shots', '#finder-pairs']) {
    await page.locator(id).scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
  }
  if ((await page.locator('#finder-pairs [data-pair]').count()) < 28) throw new Error('eight players make 28 pairs');
  await go(() => page.locator('#finder-result').selectOption({ label: 'Wins' }));
  await go(() => page.locator('#finder-score').selectOption({ label: 'Within 5 points' }));
  await go(() => combos.last().locator('a').click());
  for (const size of ['Groups of 4', 'Groups of 3']) {
    await go(() => page.locator('#finder-size').selectOption({ label: size }));
    if (!(await page.locator('#finder-fives h2').innerText()).toLowerCase().includes(size.toLowerCase())) throw new Error(`the list should be ${size}`);
  }
  await page.locator('#finder-fives').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
};
