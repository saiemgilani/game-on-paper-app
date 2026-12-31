// Records against the spread ('bball-betting-record', ACC-2026-0523): last season, sorted by points better than the spread, then as the underdog, then by head coach; then the women's college board down to the teams with few priced games.
export default async (page, base) => {
    await page.goto(`${base}/nba/teams/betting?season=2026`, { waitUntil: 'load' });
    await page.locator('#team-bets-board').waitFor();
    await page.waitForTimeout(1200);
    await page.locator('#team-bets-board th a', { hasText: 'Margin' }).click();
    await page.waitForURL(/sort=edge/);
    await page.waitForTimeout(1200);
    await page.locator('#team-bets-board th a', { hasText: 'Underdog' }).click();
    await page.waitForURL(/sort=underdog/);
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/by=coach/), page.selectOption('#team-bets-by', { label: 'By head coach' })]);
    await page.waitForTimeout(1500);
    await page.goto(`${base}/wbb/teams/betting?season=2026`, { waitUntil: 'load' });
    await page.locator('#team-bets-board').waitFor();
    await page.waitForTimeout(1200);
    await page.locator('[data-few-lines]').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
};
