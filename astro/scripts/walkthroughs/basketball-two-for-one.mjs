// 2-for-1s (BB-G62): the Nets' 2025-26 card beside the NBA average and its "?" definition, then a double-overtime final's
// play-by-play, from the key line to each marked shot. The evidence build forces every 'preview' flag on. The WNBA joins once
// sdv-db serves its 2-for-1 columns.
export default async (page, base) => {
  await page.goto(base + '/nba/team/1610612751?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const card = page.locator('#two-for-one');
  if (!(await card.count())) throw new Error('no 2-for-1 card on the team page');
  await card.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  await card.locator('button[popovertarget]').click();
  await page.waitForTimeout(3000);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await page.goto(base + '/nba/game/401810492', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.locator('#two-for-one-key').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  const marks = page.locator('tr [data-flag="bball-two-for-one"]');
  const n = await marks.count();
  if (n !== 4) throw new Error(`expected 4 marked plays, found ${n}`);
  for (let i = 0; i < n; i++) {
    await marks.nth(i).scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
  }
};
