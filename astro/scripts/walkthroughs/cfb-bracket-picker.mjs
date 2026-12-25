// Fill in a playoff bracket: two picks, the favorites for the rest, a changed mind that clears the later rounds, then a past season
// graded against what happened ('cfb-bracket-picker')
export default async (page, base) => {
    await page.goto(`${base}/playoff/pick`);
    await page.locator('#bracket-picker[data-ready]').waitFor();
    const slot = (game, side) => page.locator(`[data-game="${game}"] .pick-slot`).nth(side);
    await slot(0, 1).click();
    await slot(4, 1).click();
    await page.waitForTimeout(1200);
    await page.locator('#pick-favorites').click();
    await page.getByText('wins the title').waitFor();
    await page.waitForTimeout(1500);
    await slot(4, 0).click();
    await page.waitForTimeout(1500);
    await page.goto(`${base}/playoff/pick?season=2024&picks=85768576878`);
    await page.getByText('So far 11 of 11 are right').waitFor();
    await page.waitForTimeout(2000);
};
