// Staying in college against entering the draft: two projected picks, a college offer, then the pay and odds tables ('cfb-stay-or-go')
export default async (page, base) => {
    await page.goto(`${base}/stay-or-go`);
    await page.locator('#stay-or-go[data-ready]').waitFor();
    await page.waitForTimeout(1000);
    await page.locator('#stay-now').fill('100');
    await page.locator('#stay-now').press('Tab');
    await page.waitForTimeout(1200);
    await page.locator('#stay-later').fill('80');
    await page.locator('#stay-later').press('Tab');
    await page.waitForTimeout(1200);
    await page.locator('#stay-offer').pressSequentially('$1,500,000', { delay: 80 });
    await page.locator('#stay-verdict').waitFor();
    await page.waitForTimeout(1800);
    await page.locator('#stay-odds').scrollIntoViewIfNeeded();
    await page.waitForTimeout(1800);
};
