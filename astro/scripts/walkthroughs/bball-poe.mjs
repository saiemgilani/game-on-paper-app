// Behind bball-poe and bball-war-boards. Open the shooter list and
// compare the qualified leaderboard by variation-adjusted distance.
export default async (page, base) => {
    const visit = async path => {
        const res = await page.goto(base + path, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        if (!res?.ok()) throw new Error('Could not open ' + path);
    };
    await visit('/nba/team/1610612751?season=2027#poe');
    const section = page.locator('#poe');
    await section.locator('.poe-dot').waitFor({ timeout: 15_000 });
    await section.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(1200);
    await section.locator('summary').click();
    await section.locator('#poe-players').waitFor();
    await page.waitForTimeout(1200);
    await section.locator('.table-responsive').evaluate(el => { el.scrollLeft = el.scrollWidth; });
    await page.waitForTimeout(1000);
    await visit('/nba/leaderboards?season=2026&board=poe');
    const column = page.locator('#lb-table a[data-col="poe_z"]');
    await column.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'end' }));
    await page.waitForTimeout(900);
    await column.click();
    await page.locator('#lb-table[data-sort="poe_z"]').waitFor({ timeout: 15_000 });
    await column.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'end' }));
    await page.waitForTimeout(1200);
};
