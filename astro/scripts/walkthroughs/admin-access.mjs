// The CI runner signs in a temporary named owner locally before recording.
export default async function routeAccess(page, base) {
    await page.goto(base + '/admin/access?admin_view=preview');
    await page.locator('[data-flag="admin-access"]').waitFor();
    await page.locator('select[name="tier"]').selectOption('plus');
    await page.getByRole('button', { name: 'Apply', exact: true }).click();
    await page.locator('#route-filter').fill('NFL glossary');
    await page.getByRole('link', { name: 'Preview /nfl/glossary as plus' }).click();
    await page.frameLocator('iframe').getByRole('heading', { name: 'NFL Advanced Stats Glossary', exact: true }).waitFor({ state: 'attached' });
    const frame = page.frameLocator('iframe');
    if (await frame.locator('body').evaluate(el => getComputedStyle(el).margin !== '0px')) {
        throw new Error('The page snapshot did not load the site stylesheet');
    }
    if (await frame.locator('script, a[href], form:not([inert])').count()) throw new Error('Snapshot is interactive');
    await page.waitForTimeout(1200);
}
