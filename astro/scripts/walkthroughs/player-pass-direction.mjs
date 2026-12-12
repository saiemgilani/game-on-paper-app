// S2 ('player-pass-direction'): open a college passer's 2026 page and scroll to the Passing Direction panel under
// Situational Splits: his attempts by depth and direction, one side, no side select. The evidence build forces every
// 'preview' flag on, so the panel renders.
export default async (page, base) => {
  await page.goto(base + '/players/5141629?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  const panel = page.locator('[data-flag="player-pass-direction"]');
  if ((await panel.count()) !== 1) throw new Error(`expected one Passing Direction panel, found ${await panel.count()}`);
  if ((await panel.locator('select').count()) !== 0) throw new Error('a passer table has no side select');
  await panel.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(1500);
};
