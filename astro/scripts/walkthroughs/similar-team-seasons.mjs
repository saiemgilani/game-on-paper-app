// The longer Similar Seasons list on a team page ('similar-team-seasons'): open it, then scroll it sideways to the last measures.
export default async (page, base) => {
    await page.goto(`${base}/year/2025/team/61`, { waitUntil: 'load' });
    const more = page.locator('#similar-team-seasons-more');
    await more.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1000);
    await more.locator('summary').click();
    await more.locator('tbody tr').nth(25).waitFor();
    await page.waitForTimeout(1500);
    await more.locator('.table-responsive').evaluate((el) => el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' }));
    await page.waitForTimeout(2000);
};
