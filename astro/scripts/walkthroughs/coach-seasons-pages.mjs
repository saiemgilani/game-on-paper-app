// The coach boards' All-Time list, 100 seasons to a page ('coach-all-time'): on to the second page, back, then a new sort from the top.
export default async (page, base) => {
    await page.goto(`${base}/coaches/efficiency?view=seasons`);
    for (const id of ['coach-next', 'coach-previous']) {
        await page.locator(`#${id}`).scrollIntoViewIfNeeded();
        await page.waitForTimeout(1200);
        await page.click(`#${id}`);
        await page.waitForLoadState();
        await page.waitForTimeout(1500);
    }
};
