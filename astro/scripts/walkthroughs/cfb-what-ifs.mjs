// The same season with 24 teams, then two teams trading schedules ('cfb-playoff-formats', 'cfb-schedule-swap')
export default async (page, base) => {
    await page.goto(`${base}/playoff/formats`);
    await page.locator('#formats-table').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/format=24/), page.locator('#formats-teams').selectOption({ label: '24 teams' })]);
    await page.locator('#formats-table').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
    await page.goto(`${base}/schedule-swap?team=333&opponent=61&season=2025`);
    await page.locator('.swap-half').first().waitFor();
    await page.waitForTimeout(1800);
    await Promise.all([page.waitForURL(/opponent=2005/), page.locator('#swap-other').selectOption('/schedule-swap?team=333&opponent=2005&season=2025')]);
    await page.locator('.swap-half').first().waitFor();
    await page.waitForTimeout(1800);
};
