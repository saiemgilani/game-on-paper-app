// One week's projected yards: team passing, then one conference's passers in an earlier week ('cfb-yards-projections')
export default async (page, base) => {
    await page.goto(`${base}/yards?season=2025`);
    await page.locator('#yards-table').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/week=9/), page.locator('#yards-week').selectOption({ label: 'Week 9' })]);
    await page.locator('#yards-table').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/conference=/), page.locator('#yards-conference').selectOption({ label: 'SEC' })]);
    await page.locator('#yards-table').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/view=passers/), page.locator('#yards-view').selectOption({ label: 'Passers' })]);
    await page.locator('#yards-table, #yards-plus').first().waitFor();
    await page.waitForTimeout(1500);
};
