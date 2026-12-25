// The lineup builder ('bball-lineup-builder', ACC-2026-0514): Boston's best fives by net rating, then by defense, one of them opened, one player taken
// off, and the best fifth for the four left. The evidence build forces every 'preview' flag on.
export default async (page, base) => {
    await page.goto(`${base}/nba/lineups/build?team=BOS`, { waitUntil: 'networkidle', timeout: 90_000 });
    const fives = page.locator('[data-five]');
    if ((await fives.count()) !== 5) throw new Error(`five fives, not ${await fives.count()}`);
    await page.waitForTimeout(1500);
    const go = async (act) => {
        const from = page.url();
        await Promise.all([page.waitForURL((u) => u.href !== from, { timeout: 90_000, waitUntil: 'commit' }), act()]);
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(1500);
    };
    await go(() => page.locator('#lineup-builder-by').selectOption({ label: 'Defense' }));
    await go(() => fives.first().locator('a').first().click());
    const ids = new URL(page.url()).searchParams.get('ids')?.split(',') ?? [];
    if (ids.length !== 5) throw new Error(`a five has five players, not ${ids.length}`);
    await page.goto(`${base}/nba/lineups/build?team=BOS&ids=${ids.slice(0, 4).join(',')}`, { waitUntil: 'networkidle', timeout: 90_000 });
    await page.locator('#lineup-builder-fifth').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
};
