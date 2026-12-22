// Every displayed running total ends at the matching chart label. An excluded game cannot be plotted.
async function verifyTimeline(page, games) {
    const totals = await page.locator('.epa-plot fieldset strong').allTextContents();
    const running = await games.last().locator('td span').allTextContents();
    if (!totals.length || running.length !== totals.length || totals.some((v, i) => running[i] !== '(' + v + ')')) {
        throw new Error('Chart totals differ from the final game row');
    }
    const excluded = await page.locator('[data-flag="team-epa-timeline"] details a').evaluateAll(links => links.map(a => a.pathname));
    const counted = await games.locator('a').evaluateAll(links => links.map(a => a.pathname));
    if (counted.some(path => excluded.includes(path))) throw new Error('Excluded final appears in the totals');
}

// The evidence job forces preview features on. Exercise a fresh date baseline in each league.
export default async (page, base) => {
    for (const [prefix, team, count] of [['', '333', 15], ['/nfl', '12', 17]]) {
        const path = prefix + '/charts/team-epa?team=' + team + '&from=2025-08-01&to=2026-02-28';
        await page.goto(base + path, { waitUntil: 'networkidle', timeout: 60_000 });
        const games = page.locator('[data-flag="team-epa-timeline"] tbody tr');
        if (await games.count() !== count) throw new Error('Unexpected 2025 game count for team ' + team);
        await verifyTimeline(page, games);
        await page.locator('#show-pass').check();
        await page.locator('polyline.pass').waitFor({ state: 'visible' });
        await page.locator('#show-rush').check();
        await page.locator('#epa-from').fill('2025-12-01');
        await Promise.all([
            page.waitForURL(/from=2025-12-01/, { timeout: 30_000 }),
            page.getByRole('button', { name: 'Update', exact: true }).click(),
        ]);
        await games.first().waitFor({ state: 'visible' });
        if (await games.count() >= count) throw new Error('The shortened range did not change the chart');
        await verifyTimeline(page, games);
        if (new URL(page.url()).pathname !== new URL(base + path).pathname) throw new Error('Update lost the preview route');
        await games.first().scrollIntoViewIfNeeded();
    }
};
