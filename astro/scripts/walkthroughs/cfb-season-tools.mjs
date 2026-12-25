// Win totals after Week 6 of 2025, then two teams' starters across from each other ('cfb-win-totals', 'cfb-field-matchup')
export default async (page, base) => {
    await page.goto(`${base}/win-totals?season=2025`);
    await page.locator('#totals-table').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/week=6/), page.locator('#totals-week').selectOption({ label: 'After Week 6' })]);
    await page.locator('#totals-table').waitFor();
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/wins=10/), page.locator('#totals-wins').selectOption({ label: '10+ wins' })]);
    await page.locator('#totals-table').waitFor();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/field-matchup`);
    await page.locator('.field-turf').first().waitFor();
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/opponent=333/), page.locator('#field-opponent').selectOption({ label: 'Alabama' })]);
    await page.locator('.field-turf').first().waitFor();
    await page.waitForTimeout(1800);
};
