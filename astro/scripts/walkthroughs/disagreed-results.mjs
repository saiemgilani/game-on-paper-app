// TFD-7 ('disagreed-results'): open the 2026 week 13 page and scroll to "Where the numbers disagreed", the finals in
// which the team with the higher Deserved Win % lost; then follow the first game's link. The evidence build forces
// every 'preview' flag on, so the section renders.
export default async (page, base) => {
  await page.goto(base + '/year/2026/type/2/week/13', { waitUntil: 'networkidle', timeout: 90_000 });
  const section = page.locator('#disagreed-results');
  if ((await section.count()) !== 1) throw new Error('no "Where the numbers disagreed" section on the week 13 page');
  await section.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
  const first = section.locator('li a').first();
  if ((await first.count()) !== 1) throw new Error('the section lists no game');
  await Promise.all([page.waitForURL(/\/game\/\d+/, { timeout: 60_000 }), first.click()]);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(2000);
};
