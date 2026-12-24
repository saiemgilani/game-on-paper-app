// Role changes ('cfb-role-changes'): shares of carries, then of targets.
export default async (page, base) => {
  await page.goto(base + '/roles?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/view=targets/), page.locator('#roles-view').selectOption({ label: 'Targets' })]);
  await page.waitForLoadState('networkidle');
  await page.locator('#roles-note').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
};
