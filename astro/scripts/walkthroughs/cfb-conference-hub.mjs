// The conference hub (TFD-4, the 'cfb-conference-hub' flag; the evidence build forces every 'preview' flag on): open
// the SEC's hub, pick 2025 at the top, then the Big Ten in the Compare section, scroll the compare and by-season tables, then
// follow a season link.
export default async (page, base) => {
  await page.goto(base + '/conference/sec', { waitUntil: 'networkidle', timeout: 90_000 });
  if ((await page.locator('#conference-hub-members tbody tr').count()) < 10) throw new Error('the SEC hub has no member table');
  await page.waitForTimeout(1500);
  await page.locator('#conference-hub-controls select[name="season"]').selectOption('2025');
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/\/conference\/sec\?season=2025$/, { timeout: 60_000 }), page.locator('#conference-hub-controls button[type="submit"]').click()]);
  await page.waitForLoadState('networkidle');
  await page.locator('#conference-hub-compare-controls').scrollIntoViewIfNeeded();
  await page.locator('#conference-hub-compare-controls select[name="vs"]').selectOption('big-ten');
  await page.waitForTimeout(1000);
  await Promise.all([page.waitForURL(/\/conference\/sec\?season=2025&vs=big-ten#compare/, { timeout: 60_000 }), page.locator('#conference-hub-compare-controls button[type="submit"]').click()]);
  await page.waitForLoadState('networkidle');
  if ((await page.locator('#conference-hub-compare th', { hasText: 'Big Ten' }).count()) < 1) throw new Error('no Big Ten column in the compare table');
  await page.locator('#conference-hub-compare').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
  await page.locator('#conference-hub-seasons').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/season=2012/, { timeout: 60_000 }), page.locator('#conference-hub-seasons a', { hasText: '2012' }).click()]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
};
