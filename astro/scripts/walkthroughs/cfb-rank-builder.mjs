// Weigh a ranking by hand, then the bowl chances in the middle of a season ('cfb-rank-builder', 'cfb-bowl-eligibility')
export default async (page, base) => {
    await page.goto(`${base}/rankings/build?season=2025`);
    await page.locator('#rank-builder[data-ready]').waitFor();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Results and schedule' }).click();
    await page.waitForTimeout(1500);
    await page.locator('#weight-efficiency').fill('80');
    await page.waitForTimeout(1500);
    await page.locator('#rank-table').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/bowl-eligibility?season=2025&week=9`);
    await page.locator('#bowls-alive').waitFor();
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/week=12/), page.locator('#bowls-week').selectOption({ label: 'After Week 12' })]);
    await page.locator('#bowls-alive').waitFor();
    await page.waitForTimeout(1800);
};
