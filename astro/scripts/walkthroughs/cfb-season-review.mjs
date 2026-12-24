// A team's season review: read last season's sentences and tables, then change the season.
export default async (page, base) => {
    await page.goto(`${base}/team/61/review?season=2025`, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    for (const id of ['#review-games', '#review-units', '#review-note']) {
        await page.locator(id).scrollIntoViewIfNeeded();
        await page.waitForTimeout(1500);
    }
    await page.locator('#review-season').scrollIntoViewIfNeeded();
    await Promise.all([page.waitForURL(/season=2024/), page.selectOption('#review-season', { label: '2024' })]);
    await page.waitForLoadState('load');
    await page.locator('#review-games').waitFor(); // the unavailable page has the season menu too
    await page.waitForTimeout(2000);
};
