// Ratings by date (ACC-2026-0426), behind 'bball-past-ratings': pick the season's second rating date, sort by defense, then last season. Pass
// WALKTHROUGH_COOKIE (see README.md) or run against a tree with the flags forced on.
export default async (page, base) => {
  const res = await page.goto(base + '/nba/players/ratings', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
  const pick = async (selector, index, url) => {
    await page.waitForSelector(selector, { timeout: 30_000 });
    await page.waitForTimeout(1000);
    await Promise.all([page.waitForURL(url, { timeout: 60_000 }), page.selectOption(selector, { index })]);
  };
  const dates = await page.locator('#past-date option').count();
  await pick('#past-date', dates - 2, /date=/);
  await page.waitForSelector('#past-table', { timeout: 30_000 });
  await Promise.all([page.waitForURL(/sort=def/, { timeout: 60_000 }), page.locator('#past-table thead a', { hasText: 'Defense' }).click()]);
  await pick('#past-season', 1, /season=/);
  await page.waitForSelector('#past-table', { timeout: 30_000 });
  await page.mouse.wheel(0, 500);
  await page.waitForTimeout(1500);
};
