// Movers ('cfb-movers'): the opening week, then an earlier one, which has no player section.
export default async (page, base) => {
  await page.goto(base + '/movers', { waitUntil: 'networkidle', timeout: 90_000 });
  const week = page.locator('#movers-week');
  await week.waitFor();
  await page.waitForTimeout(2000);
  await Promise.all([page.waitForURL(/week=/), week.selectOption({ index: 5 })]);
  await page.waitForTimeout(2000);
};
