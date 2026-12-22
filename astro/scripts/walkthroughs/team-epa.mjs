// The evidence job forces preview features on. Exercise a fresh date baseline in each league.
export default async (page, base) => {
    for (const [prefix, team, count] of [['', '333', 15], ['/nfl', '12', 17]]) {
        const path = prefix + '/charts/team-epa?team=' + team + '&from=2025-08-01&to=2026-02-28';
        await page.goto(base + path, { waitUntil: 'networkidle', timeout: 60_000 });
        const games = page.locator('[data-flag="team-epa-timeline"] tbody tr');
        if (await games.count() !== count) throw new Error('Unexpected 2025 game count for team ' + team);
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
        await games.first().scrollIntoViewIfNeeded();
    }
};
