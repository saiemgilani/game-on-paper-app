// The territory map a few weeks apart, then the ready-made charts and the compact view ('cfb-territory', 'chart-presets', 'compact-view')
export default async (page, base) => {
    await page.goto(`${base}/territory?season=2025&week=0`);
    await page.waitForTimeout(1500);
    for (const week of ['week=5', 'week=12']) {
        const to = await page.locator(`#territory-week option[value*="${week}"]`).getAttribute('value');
        await page.goto(`${base}${to}`);
        await page.waitForTimeout(1200);
    }
    await page.locator('#territory-captures-heading').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/charts/builder`);
    await page.getByRole('link', { name: 'Late downs, both sides' }).click();
    await page.waitForLoadState('load');
    await page.waitForTimeout(2000);
    await page.locator('#compact-view button').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1500);
};
