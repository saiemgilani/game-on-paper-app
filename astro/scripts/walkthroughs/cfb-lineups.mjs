// An All-America ballot and one team's all-time roster, then a kneel-out and a conference's members ('cfb-award-ballot',
// 'cfb-all-time-roster', 'football-kneel-out', 'cfb-conference-history')
export default async (page, base) => {
    await page.goto(`${base}/ballot?season=2025`);
    await page.locator('#lineup-picker[data-ready]').waitFor();
    await page.locator('#spot-0').selectOption({ index: 2 });
    await page.waitForTimeout(1000);
    await page.locator('#lineup-fill').click();
    await page.waitForTimeout(1800);
    await page.goto(`${base}/all-time-roster?team=61`);
    await page.locator('#lineup-picker[data-ready]').waitFor();
    await page.locator('#lineup-fill').click();
    await page.waitForTimeout(1800);
    await page.goto(`${base}/kneel`);
    await page.locator('#kneel-out[data-ready]').waitFor();
    await page.locator('#kneel-timeouts').selectOption('0');
    await page.waitForTimeout(1500);
    await page.goto(`${base}/conferences/history?conference=ACC`);
    await page.locator('#membership-moves').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
};
