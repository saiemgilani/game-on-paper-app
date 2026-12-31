// Local temporary owner session only. Inspect a declared read without opening a data source or voting.
export default async function datasetImpact(page, base) {
    await page.goto(base + '/admin/dataset-impact?admin_view=preview');
    const main = page.locator('main[data-flag="admin-dataset-impact"]');
    await main.locator('input[name=q]').fill('shot_quality_season');
    await main.locator('select[name=league]').selectOption('wbb');
    await main.locator('select[name=kind]').selectOption('table');
    await main.getByRole('button', { name: 'Apply' }).click();
    await page.waitForURL(url => url.searchParams.get('q') === 'shot_quality_season');
    await main.locator('summary').filter({ hasText: 'wbb/shot_quality_season' }).click();
    // The comparison build promotes preview flags. The same consumer is then plain text.
    const feature = main.locator('li').filter({ has: page.getByText('bball-poe', { exact: true }) });
    await feature.locator('summary').click();
    await feature.getByText('/nba/game/401811022', { exact: true }).waitFor();
    await main.locator('summary').filter({ hasText: 'Upstream sources' }).click();
    await main.locator('code').filter({ hasText: 'ncaa_wbb_shots' }).first().waitFor();
    await main.getByRole('link', { name: 'Reset' }).click();
    await page.waitForURL(url => !url.searchParams.has('q'));
}
