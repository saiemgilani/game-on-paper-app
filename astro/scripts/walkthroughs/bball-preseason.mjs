// Preseason outlook ('bball-preseason', ACC-2026-0316): sort by who moved most since, then keep one conference.
export default async (page, base) => {
    await page.goto(`${base}/mbb/teams/preseason?season=2026`, { waitUntil: 'load' });
    await page.locator('#preseason-board').waitFor();
    await page.waitForTimeout(1200);
    await page.locator('#preseason-board th a', { hasText: 'Moved' }).click();
    await page.waitForURL(/sort=moved/);
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/conference=/), page.selectOption('#preseason-conference', { index: 1 })]);
    await page.waitForTimeout(1500);
};
