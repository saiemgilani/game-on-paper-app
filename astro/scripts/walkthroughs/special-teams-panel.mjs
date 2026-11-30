// Open a season team page, read the kick-return "noisier" mark, then collapse and expand the
// Special Teams panel ('cfb-special-teams-phase'), the way a reader does. The evidence build forces
// every 'preview' flag on (lighthouse-compare.mjs), so the clean URL renders the flagged panel.
export default async (page, base) => {
  await page.goto(base + '/year/2025/team/2655', { waitUntil: 'networkidle', timeout: 90_000 });
  const toggle = page.locator('a[data-bs-toggle="collapse"][href="#special-teams-phase"]');
  // the flow exists to exercise this panel: a missing toggle is a failed recording, not a skip
  if ((await toggle.count()) !== 1) throw new Error(`expected one Special Teams toggle, found ${await toggle.count()}`);
  await toggle.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1200);
  // the kick-return row carries the visible "noisier" mark; its hover says why
  const badge = page.locator('#special-teams-phase tr[data-phase="kick_return"] .badge', { hasText: 'noisier' });
  await badge.waitFor({ state: 'visible', timeout: 5000 });
  await badge.hover();
  await page.waitForTimeout(1200);
  await toggle.click();
  // assert the panel actually collapsed and reopened, not just that the clicks completed
  await page.locator('#special-teams-phase').waitFor({ state: 'hidden', timeout: 5000 });
  await page.waitForTimeout(800);
  await toggle.click();
  await page.locator('#special-teams-phase').waitFor({ state: 'visible', timeout: 5000 });
  await page.waitForTimeout(1200);
};
