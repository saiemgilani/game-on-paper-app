// The recorded UI stays on the matrix. Check the response separately so the
// walkthrough never publishes a paid board or the local owner credential.
async function checkBoard(page, base, tier) {
    const params = new URLSearchParams({ admin_view: 'preview', surface: 'preview', tier, frame: '/leaders/teams?view=programs' });
    const response = await page.request.get(base + '/admin/access?' + params, { maxRedirects: 0 });
    const headers = response.headers();
    if (response.status() !== 200 || headers['cache-control'] !== 'private, no-store' ||
        headers['x-gop-offline'] || headers['set-cookie'] || !headers['content-security-policy']?.includes('sandbox')) {
        throw new Error('Expected a private, read-only program board for ' + tier);
    }
    // The runner installs the browser outside the app worktrees. Use an inert
    // template in that browser and never attach paid rows to the recorded page.
    return page.evaluate(({ html, tier }) => {
        const template = document.createElement('template');
        template.innerHTML = html;
        const fragment = template.content;
        const rows = Array.from(fragment.querySelectorAll('#team-leaders tbody tr'), row => row.outerHTML);
        const guest = tier === 'guest';
        if (guest ? rows.length !== 5 : rows.length <= 5) throw new Error('Unexpected program row count for ' + tier);
        if (Boolean(fragment.querySelector('#plus-teaser')) !== guest) throw new Error('Unexpected program teaser for ' + tier);
        if (fragment.querySelector('script, a[href], form:not([inert])')) throw new Error('Program snapshot is interactive');
        return rows;
    }, { html: await response.text(), tier });
}

// The CI runner signs in a temporary named owner locally before recording.
export default async function routeAccess(page, base) {
    await page.goto(base + '/admin/access?admin_view=preview');
    await page.locator('[data-flag="admin-access"]').waitFor();
    // Compare privileges on the same server-rendered matrix. The site decides access.
    // Keep all account actions and downloads out of the walkthrough.
    const check = async (path, guest, member) => {
        const row = page.locator('tr[data-route]').filter({ has: page.getByText(path, { exact: true }) });
        const label = await row.locator('td[data-access]').evaluate(cell => getComputedStyle(cell, '::before').content);
        if (page.viewportSize().width < 992 && label !== JSON.stringify(guest)) throw new Error('Missing chosen plan label for ' + path);
        const cells = (await row.locator('td').allTextContents()).slice(1);
        if (cells.length !== 6 || cells[0] !== guest || cells.slice(1).some(cell => cell !== member)) {
            throw new Error('Unexpected leaderboard access for ' + path);
        }
    };
    for (const prefix of ['', '/nfl']) {
        await check(prefix + '/leaders/teams?view=programs', 'Teaser', 'Open');
        await check(prefix + '/leaders/teams?season=2025', 'Open', 'Open');
        await check(prefix + '/leaders/special-teams?season=2025', 'Open', 'Open');
        await check(prefix + '/coaches/efficiency?view=seasons', 'Teaser', 'Open');
        await check(prefix + '/coaches/efficiency', 'Open', 'Open');
    }
    // The five teaser rows must be exactly the leading rows, including every
    // cell and attribute. Do not print the paid data on a mismatch.
    const guest = await checkBoard(page, base, 'guest');
    const plus = await checkBoard(page, base, 'plus');
    const pro = await checkBoard(page, base, 'pro');
    const back = await checkBoard(page, base, 'guest');
    if (pro.length !== plus.length || pro.some((row, i) => row !== plus[i]) ||
        guest.some((row, i) => row !== plus[i] || row !== back[i])) {
        throw new Error('Program board rows changed across the plan switch');
    }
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
