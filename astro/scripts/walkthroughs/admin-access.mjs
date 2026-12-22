// The CI runner signs in a temporary named owner locally before recording.
export default async function routeAccess(page, base) {
    await page.goto(base + '/admin/access?admin_view=preview');
    await page.locator('[data-flag="admin-access"]').waitFor();
    await page.locator('select[name="tier"]').selectOption('plus');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    const filter = page.locator('#route-filter');
    const count = page.locator('#route-count');
    await filter.fill('no matching route');
    await count.filter({ hasText: 'No matching routes.' }).waitFor();
    await filter.fill('NFL glossary');
    await count.filter({ hasText: /^1 of \d+ routes$/ }).waitFor();
    await page.getByRole('link', { name: 'Preview /nfl/glossary as plus' }).click();
    const frame = page.frameLocator('iframe');
    await frame.locator('.glossary-entry[data-sports~="football"]').first().waitFor({ state: 'attached' });
    const title = await frame.locator('title').first().textContent();
    if (!title?.startsWith('NFL Advanced Stats Glossary:')) throw new Error('Expected the NFL glossary');
    // PR evidence turns on basketball. The shared glossary then names both sports in its H1.
    const basketball = await frame.locator('.glossary-entry[data-sports~="basketball"]').count();
    const name = basketball ? 'Advanced Stats Glossary: Football and Basketball' : 'NFL Advanced Stats Glossary';
    await frame.getByRole('heading', { level: 1, name, exact: true }).waitFor({ state: 'attached' });
    if (await frame.locator('body').evaluate(el => getComputedStyle(el).margin !== '0px')) {
        throw new Error('The page snapshot did not load the site stylesheet');
    }
    if (await frame.locator('script, a[href], form:not([inert])').count()) throw new Error('Snapshot is interactive');
    await page.waitForTimeout(1200);
}
