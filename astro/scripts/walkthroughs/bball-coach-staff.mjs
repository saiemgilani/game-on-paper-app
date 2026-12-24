// Coaching staffs ('bball-coach-staff', ACC-2026-0540): last season's staffs, one coach's jobs, and a season back from there.
export default async (page, base) => {
    await page.goto(`${base}/nba/coaches/staff`, { waitUntil: 'load' });
    await page.locator('#coach-staff-teams').waitFor();
    await page.waitForTimeout(1200);
    await Promise.all([page.waitForURL(/season=2026/), page.selectOption('#coach-staff-season', { label: '2025-26' })]);
    await page.waitForTimeout(1000);
    await page.locator('#coach-staff-teams td a').nth(1).click();
    await page.waitForURL(/coach=\d+/);
    await page.waitForTimeout(1500);
    await page.locator('#coach-staff-jobs th a').last().click();
    await page.waitForURL(/staff\?season=/);
    await page.waitForTimeout(1200);
};
