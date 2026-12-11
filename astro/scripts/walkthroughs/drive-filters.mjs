// Drives filter + sort bar (G23, flag game-drive-filters) and Fourth Down Decisions inside Team Stats (G26, flag
// decision-in-team-stats) on a CFB game: on a phone, the Team Stats Drives tab first (the decisions table sits under
// Turnovers there); then the drives list opened, narrowed to scoring drives, sorted by EPA, narrowed to the 4th
// quarter, and reset. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
  await page.goto(base + '/game/401869533', { waitUntil: 'networkidle', timeout: 90_000 });
  const tab = page.locator('#gp-tab-drives');
  if (await tab.isVisible()) {
    await tab.click();
    const decisions = page.locator('[data-flag="decision-in-team-stats"]');
    if (await decisions.isVisible()) await decisions.scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
  }
  await page.locator('a[href="#drives"]').first().click();
  const bar = page.locator('[data-drive-filters]');
  await bar.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const pick = async (choice, value) => {
    await bar.locator(`[data-drive-choice="${choice}"]`).selectOption(value);
    await page.waitForTimeout(1500);
  };
  await pick('result', 'g:score');
  await pick('sort', 'epa');
  await pick('period', 'q4');
  await pick('period', '');
  await pick('result', '');
  await pick('sort', '');
};
