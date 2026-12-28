// Run only on the isolated browser profile used by PR walkthroughs.
export default async function pinGame(page, base) {
    await page.goto(base + '/nfl/year/2025/type/2/week/13', { waitUntil: 'domcontentloaded' });
    const root = page.locator('[data-flag="scoreboard-pins"]');
    const order = () => page.locator('.game-compact-list a.game-banner').evaluateAll(nodes => nodes.map(a => a.href));
    await root.locator('summary').click();
    const slate = await order();
    const choice = root.getByRole('checkbox').first();
    await choice.waitFor();
    const search = root.getByRole('searchbox');
    if (await search.count()) {
        const total = await root.getByRole('checkbox').count();
        await search.fill('ZZZZZZ');
        if (await root.getByRole('checkbox').count()) throw Error('Unmatched game not hidden');
        await search.clear();
        if (await root.getByRole('checkbox').count() !== total) throw Error('Missing games after clearing the filter');
    }
    await choice.focus();
    await page.keyboard.press('Space');
    const pin = root.locator('li a');
    await pin.waitFor();
    if (await pin.count() !== 1 || await pin.evaluate(a => a.href) !== slate[0]) throw new Error('Unexpected pinned game');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await pin.waitFor();
    if (JSON.stringify(await order()) !== JSON.stringify(slate)) throw new Error('Scoreboard order changed');
    await root.locator('summary').click();
    if (!await choice.isChecked()) throw new Error('Missing pin after reload');
    await root.getByRole('button', { name: 'Clear pins on this page' }).click();
    await pin.waitFor({ state: 'detached' });
    if (await pin.count() || await choice.isChecked()) throw new Error('Pin not cleared');
}
