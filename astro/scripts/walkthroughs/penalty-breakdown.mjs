// 'penalty-breakdown' (preview): open a final game's "Penalties by unit" list under the box score and read each team's
// accepted penalties by unit. The evidence build forces every 'preview' flag on. On a phone the list sits in the Box tab.
export default async (page, base) => {
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  const panel = page.locator('[data-flag="penalty-breakdown"]');
  if ((await panel.count()) !== 1) throw new Error(`expected one penalties list, found ${await panel.count()}`);
  if (!(await panel.isVisible())) await page.locator('[data-gp-tab="box"]').click();
  await panel.locator('summary').scrollIntoViewIfNeeded();
  await panel.locator('summary').click();
  await panel.locator('tfoot').waitFor({ state: 'visible', timeout: 10_000 });
  if ((await panel.locator('tbody tr').count()) !== 3) throw new Error('expected offense, defense and special teams rows');
  await panel.locator('tfoot').scrollIntoViewIfNeeded();
  await page.waitForTimeout(3000);
};
