// Skill scores ('bball-skills', ACC-2026-0511): last season by rim protection, one team, the badges, then the team grades, then skills beside impact.
export default async (page, base) => {
    await page.goto(`${base}/nba/players/skills?season=2026`, { waitUntil: 'load' });
    await page.locator('#skills-board').waitFor();
    await page.waitForTimeout(1200);
    await page.locator('#skills-board th a', { hasText: 'Rim' }).click();
    await page.waitForURL(/sort=rim/);
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/team=\d+/), page.selectOption('#skills-team', { label: 'OKC' })]);
    await page.waitForTimeout(1200);
    await page.goto(`${base}/nba/players/skills?season=2026&view=badges`, { waitUntil: 'load' });
    await page.locator('#skills-badges').waitFor();
    await page.waitForTimeout(1200);
    await page.locator('#skills .nav-link', { hasText: 'Teams' }).click();
    await page.waitForURL(/view=teams/);
    await page.waitForTimeout(1200);
    await page.locator('#skills .nav-link', { hasText: 'Impact' }).click();
    await page.waitForURL(/view=impact/);
    await page.waitForTimeout(1200);
    await page.locator('#skills-impact th a', { hasText: 'Gap' }).click();
    await page.waitForURL(/sort=gap/);
    await page.waitForTimeout(1500);
};
