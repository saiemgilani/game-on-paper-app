// Wins above expected for one season, a coach's career, then two coaches side by side with a third typed in and seasons lined up by year on the job
// ('cfb-coach-wins', 'cfb-coach-records', 'cfb-coach-compare')
const go = async (page, url) => { await page.goto(url, { waitUntil: 'networkidle', timeout: 90_000 }); await page.waitForTimeout(1500); };
const seen = async (page, id) => { await page.locator(id).scrollIntoViewIfNeeded(); await page.waitForTimeout(1500); };

export default async (page, base) => {
    await go(page, `${base}/head-coaches`);
    await page.locator('#coach-wins-season').selectOption({ label: '2025' });
    await page.waitForURL(/season=2025/, { timeout: 30_000 });
    await seen(page, '#coach-wins-table');
    await go(page, `${base}/head-coaches/nick-saban`);
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(1500);
    await go(page, `${base}/head-coaches/compare?coach=nick-saban&coach=dabo-swinney`);
    await page.locator('input[name=coach]').nth(2).fill('Kirby Smart');
    await page.locator('select[name=by]').selectOption('year');
    await page.locator('#coach-compare-form button[type=submit]').click();
    await page.waitForURL(/by=year/, { timeout: 30_000 });
    const names = await page.locator('#coach-compare-table thead th').count();
    if (names !== 4) throw new Error(`expected three coaches, found ${names - 1}`);
    await seen(page, '#coach-compare-table');
    await seen(page, '#coach-compare-seasons');
};
