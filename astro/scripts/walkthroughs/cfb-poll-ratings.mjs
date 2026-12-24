// GoP vs Polls with ESPN's FPI, the preseason places and the week's moves beside each poll: read the table, open another week,
// then another poll ('cfb-poll-ratings')
export default async (page, base) => {
    await page.goto(`${base}/rankings?view=gop&poll=ap&season=2026`, { waitUntil: 'load' });
    await page.waitForTimeout(1200);
    await page.locator('#rankings-disagreements').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1500);
    for (const pick of ['week=9', 'poll=coaches']) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
        await page.waitForTimeout(700);
        const select = page.locator('main select, .container select').filter({ has: page.locator(`option[value*="${pick}"]`) }).first();
        const value = await select.locator(`option[value*="${pick}"]`).first().getAttribute('value');
        await Promise.all([page.waitForURL((u) => u.href.includes(pick)), select.selectOption(value)]);
        await page.locator('#rankings-gop').waitFor();
        await page.waitForTimeout(1500);
    }
};
