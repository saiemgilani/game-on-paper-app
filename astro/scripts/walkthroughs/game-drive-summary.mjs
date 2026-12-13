// G2 ('game-drive-summary', preview): open a final game's Drives panel and read the condensed Drive Summary at its top,
// one row per team for the whole game (moved out of Team Stats, Jack 2026-12-13), then scroll on into the drive list.
// The evidence build forces every 'preview' flag on. Phone and desktop run the same steps: the Drives panel is outside
// the phone layout's Team Stats tabs.
export default async (page, base) => {
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#team-stats [data-flag="game-drive-summary"]').count()) !== 0) throw new Error('the Drive Summary is still in Team Stats');
  await page.locator('a[href="#drives"]').first().click();
  const table = page.locator('#drives [data-flag="game-drive-summary"] table');
  if ((await table.count()) !== 1) throw new Error(`expected one Drive Summary table in Drives, found ${await table.count()}`);
  // a count passes on a collapsed panel too: wait for the click to open it
  await table.waitFor({ state: 'visible', timeout: 10_000 });
  await table.scrollIntoViewIfNeeded();
  if ((await table.locator('tbody tr').count()) !== 2) throw new Error('expected one Drive Summary row per team');
  await page.waitForTimeout(2500);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(2000);
};
