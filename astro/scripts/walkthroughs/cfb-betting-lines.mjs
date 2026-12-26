// Our lines beside the market's, then records against the spread ('cfb-line-board', 'cfb-betting-record'): open a graded week, read the
// season's record, cross to the team records, sort them as the underdog, then by head coach and by situation
export default async (page, base) => {
    const top = async () => {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await page.waitForTimeout(700);
    };
    const pick = async (select, part, ready) => {
        await top();
        const value = await page.locator(`${select} option[value*="${part}"]`).first().getAttribute('value');
        await Promise.all([page.waitForURL((u) => u.href.includes(part)), page.locator(select).selectOption(value)]);
        await page.locator(ready).waitFor();
        await page.waitForTimeout(1300);
    };
    await page.goto(`${base}/lines?season=2025`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    await pick('#lines-week', 'week=8', '#lines-table');
    await page.locator('#lines-record').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    await page.locator('#lines-note a[href*="/against-the-spread"]').click();
    await page.locator('#bets-table').waitFor();
    await page.waitForTimeout(1200);
    await page.locator('#bets-table th a', { hasText: 'Underdog' }).click();
    await page.waitForURL(/sort=/);
    await page.waitForTimeout(1300);
    await pick('#bets-view', 'by=coach', '#bets-table');
    await pick('#bets-view', 'by=situation', '#bets-situations');
};
