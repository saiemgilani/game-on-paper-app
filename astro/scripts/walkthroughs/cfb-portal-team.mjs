// One team on the transfer portal page ('cfb-portal-team'): its totals and its count at each position.
export default async (page, base) => {
  await page.goto(base + '/portal', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/team=61/), page.locator('#portal-team').selectOption({ value: await page.locator('#portal-team option', { hasText: /^Georgia$/i }).getAttribute('value') })]);
  await page.locator('#portal-team-summary').waitFor();
  await page.waitForTimeout(1500);
  await page.locator('#portal-positions').scrollIntoViewIfNeeded();
  await page.waitForTimeout(2000);
};
