// Follow a rivalry, then two conferences from the standings, and see their games first on a week's scoreboard ('cfb-follow-conferences')
export default async (page, base) => {
    await page.goto(`${base}/rivalries`);
    await page.getByRole('checkbox', { name: /^Follow Iron Bowl/ }).check();
    await page.waitForTimeout(1200);
    await page.goto(`${base}/standings`);
    await page.locator('#follow-groups summary').click();
    await page.getByRole('checkbox', { name: 'MAC', exact: true }).check();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/year/2025/type/2/week/13`);
    await page.locator('#follow-groups summary').click();
    await page.waitForTimeout(1500);
    await page.getByRole('checkbox', { name: 'MAC', exact: true }).uncheck();
    await page.waitForTimeout(1500);
};
