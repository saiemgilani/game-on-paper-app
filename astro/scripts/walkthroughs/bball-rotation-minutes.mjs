// Who plays when ('bball-rotation-minutes', ACC-2026-0521): Boston's 2025-26, its last ten games, one player's shifts, then Duke's halves.
export default async (page, base) => {
    await page.goto(`${base}/nba/teams/rotation?team=1610612738&season=2026`, { waitUntil: 'load' });
    await page.locator('#rotation-board').waitFor();
    await page.waitForTimeout(1500);
    await page.locator('#rotation-positions').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/games=10/), page.selectOption('#rotation-games', { label: 'Last 10' })]);
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/player=/), page.click('#rotation-board tbody a >> nth=0')]);
    await page.locator('#rotation-shifts').waitFor();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/mbb/teams/rotation?team=150&season=2026`, { waitUntil: 'load' });
    await page.locator('#rotation-board').waitFor();
    await page.waitForTimeout(1500);
};
