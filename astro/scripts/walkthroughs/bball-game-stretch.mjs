// Pick a stretch of a final on its lead chart ('bball-game-stretch', ACC-2026-0717): tap the two ends of the second quarter, drag over a stretch of
// the third, then the whole game.
export default async (page, base) => {
    const res = await page.goto(`${base}/nba/game/401909279`, { waitUntil: 'load', timeout: 90_000 });
    if (!res || !res.ok()) throw new Error(`goto failed: status ${res ? res.status() : '(no response)'}`);
    const chart = page.locator('[data-stretch-chart]');
    await chart.waitFor({ timeout: 30_000 });
    await chart.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1200);
    const box = await chart.boundingBox();
    const at = (share) => [box.x + box.width * share, box.y + box.height / 2];
    await page.mouse.click(...at(0.26));
    await page.waitForTimeout(1000);
    await page.mouse.click(...at(0.49));
    await page.waitForTimeout(1500);
    await page.mouse.move(...at(0.52));
    await page.mouse.down();
    await page.mouse.move(...at(0.7), { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(1500);
    await page.click('[data-stretch-whole]');
    await page.waitForTimeout(1500);
};
