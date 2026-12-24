// Best and worst games by team ('bball-team-range', ACC-2026-0539): pick points allowed, leave out the ends, then sort by the steadiest team.
export default async (page, base) => {
    await page.goto(`${base}/nba/teams/range?season=2026`, { waitUntil: 'load' });
    await page.locator('#team-range-board').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/stat=allowed/), page.selectOption('#team-range-stat', { label: 'Points allowed' })]);
    await page.waitForTimeout(1000);
    await Promise.all([page.waitForURL(/trim=1/), page.selectOption('#team-range-trim', { label: 'Without its best and worst' })]);
    await page.waitForTimeout(1000);
    await page.locator('#team-range-board th a', { hasText: 'Gap' }).click();
    await page.waitForURL(/sort=gap/);
    await page.waitForTimeout(1500);
};
