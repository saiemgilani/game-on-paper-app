// Playoff history: this season's bracket, a past one, then the records ('cfb-playoff-history')
export default async (page, base) => {
    await page.goto(`${base}/playoff/history`);
    await page.locator('#cfp-schools').waitFor();
    await page.waitForTimeout(1500);
    await Promise.all([page.waitForURL(/season=2024/), page.locator('#cfp-season').selectOption({ label: '2024' })]);
    await page.getByText('Ohio State won the title').waitFor();
    await page.waitForTimeout(1500);
    for (const id of ['#cfp-seeds', '#cfp-schools', '#cfp-upsets']) { await page.locator(id).scrollIntoViewIfNeeded(); await page.waitForTimeout(1200); }
};
