// The season wall ('bball-season-wall', ACC-2026-0715) and a group's minutes on it ('bball-wall-group', ACC-2026-0716): the league's thirty walls,
// Oklahoma City's 2025-26 with one minute read, then two players laid over it.
export default async (page, base) => {
    await page.goto(`${base}/nba/teams/wall?season=2026`, { waitUntil: 'load' });
    await page.locator('#season-wall').waitFor();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/nba/teams/wall?team=1610612760&season=2026`, { waitUntil: 'load' });
    const row = page.locator('svg[data-cells]').nth(4);
    await row.scrollIntoViewIfNeeded();
    await row.click({ position: { x: 40, y: 6 } });
    await page.waitForTimeout(1500);
    await page.goto(`${base}/nba/teams/wall?team=1610612760&season=2026&players=1628983,1631096`, { waitUntil: 'load' });
    await page.locator('#wall-group-line').waitFor();
    await page.waitForTimeout(2000);
};
