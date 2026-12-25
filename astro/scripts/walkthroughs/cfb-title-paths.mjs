// Pick the league games that are left, see who to root for, use the real results, then move three teams ('cfb-title-paths', 'cfb-realignment')
export default async (page, base) => {
    await page.goto(`${base}/conferences/paths?season=2025&week=12`);
    await page.locator('#title-paths[data-ready]').waitFor();
    await page.locator('.path-side').nth(1).click();
    await page.waitForTimeout(1000);
    await page.locator('#paths-team').selectOption({ label: 'Alabama' });
    await page.locator('#paths-rooting').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
    await page.locator('#paths-actual').click();
    await page.getByText('play for the title').waitFor();
    await page.waitForTimeout(1800);
    await page.goto(`${base}/realignment`);
    await page.locator('#realign[data-ready]').waitFor();
    for (const [team, to] of [['26', 'Pac-12'], ['30', 'Pac-12'], ['87', 'ACC']]) {
        await page.locator('#realign-team').selectOption(team);
        await page.locator('#realign-to').selectOption(to);
        await page.locator('#realign-move').click();
        await page.waitForTimeout(700);
    }
    await page.locator('#realign-table').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
};
