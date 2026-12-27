// Local, temporary owner session only. Never create or update a real flag.
export default async function flagLifecycle(page, base) {
    await page.goto(base + '/admin/flag-lifecycle?admin_view=preview');
    const main = page.locator('[data-flag="admin-flag-lifecycle"]');
    await main.locator('select[name=view]').selectOption('controls');
    await main.locator('select[name=owner]').selectOption('platform');
    await main.getByRole('button', { name: 'Apply' }).click();
    await page.waitForURL(url => url.searchParams.get('view') === 'controls');
    await main.locator('summary').first().click();
    await main.locator('details[open]').waitFor();
    await page.waitForTimeout(1200);
    await main.getByRole('link', { name: 'Reset' }).click();
    await page.waitForURL(url => !url.searchParams.has('view'));
}
