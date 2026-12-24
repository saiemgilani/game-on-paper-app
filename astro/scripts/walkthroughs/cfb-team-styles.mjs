// Offense profile: read the board, open each view, then sort it another way ('cfb-team-styles')
export default async (page, base) => {
    await page.goto(`${base}/styles?season=2025`, { waitUntil: 'load' });
    await page.waitForTimeout(1500);
    for (const id of ['#styles-view', '#styles-view', '#styles-sort']) {
        const next = await page.locator(id).evaluate((s) => s.options[(s.selectedIndex + 1) % s.options.length].value);
        await Promise.all([page.waitForURL((u) => u.href.endsWith(next)), page.locator(id).selectOption(next)]);
        await page.locator('table').first().waitFor();
        await page.waitForTimeout(1500);
    }
};
