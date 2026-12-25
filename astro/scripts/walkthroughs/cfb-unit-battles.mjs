// Run and pass battles: read the week being played and the season record, open an earlier week with its results,
// then the season before ('cfb-unit-battles')
export default async (page, base) => {
    const pick = async (select, part) => {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await page.waitForTimeout(700);
        const value = await page.locator(`${select} option[value*="${part}"]`).first().getAttribute('value');
        await Promise.all([page.waitForURL((u) => u.href.includes(part)), page.locator(select).selectOption(value)]);
        await page.locator('#battles-table').waitFor();
        await page.waitForTimeout(1500);
    };
    await page.goto(`${base}/battles?season=2026`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    await page.locator('#battles-record').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await pick('#battles-week', 'week=8');
    await page.locator('#battles-key').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    await pick('#battles-season', 'season=2025');
};
