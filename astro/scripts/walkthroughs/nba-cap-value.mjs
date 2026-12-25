// The NBA cap sheet with what each player's wins would cost beside his salary, then the note under it ('nba-cap-value')
export default async (page, base) => {
    await page.goto(`${base}/nba/team/1610612751/cap`);
    await page.locator('[data-flag="nba-cap-value"]').first().waitFor();
    await page.waitForTimeout(1200);
    await page.locator('#nba-cap-grid').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
    await page.locator('#nba-cap-worth-note').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
};
