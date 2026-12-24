// Hometowns ('cfb-hometowns'): one team's map, then every team with players from a state picked on it.
export default async (page, base) => {
  await page.goto(base + '/hometowns?season=2026', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/team=61/), page.locator('#hometown-team').selectOption({ value: await page.locator('#hometown-team option', { hasText: /^Georgia$/i }).getAttribute('value') })]);
  await page.locator('#hometown-map').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/state=TX/), page.locator('#hometown-map a[aria-label^="Texas"]').click()]);
  await page.locator('#hometown-state').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
};
