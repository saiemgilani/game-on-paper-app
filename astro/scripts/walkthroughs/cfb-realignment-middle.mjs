// The realignment map's middle ('cfb-realignment'): each conference's, then where it goes when a team moves.
export default async (page, base) => {
    await page.goto(`${base}/realignment`, { waitUntil: 'load' });
    await page.waitForSelector('#realign[data-ready="true"]');
    await page.locator('#realign-near').scrollIntoViewIfNeeded();
    await page.locator('#realign-near', { hasText: 'near ' }).waitFor(); // the towns load after the page
    for (const league of ['Big Ten', 'SEC']) {
        await page.selectOption('#realign-map-league', league);
        await page.waitForTimeout(1500);
    }
    await page.selectOption('#realign-team', '26');
    await page.selectOption('#realign-to', 'SEC');
    await page.click('#realign-move');
    await page.locator('#realign-near').scrollIntoViewIfNeeded();
    await page.waitForTimeout(2000);
};
