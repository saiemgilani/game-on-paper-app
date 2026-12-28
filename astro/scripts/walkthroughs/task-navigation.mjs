// Use a preview session. The directory must reuse the selected league's real links.
export default async function taskNavigation(page, base) {
    const viewport = page.viewportSize();
    try {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.goto(base + '/nfl', { waitUntil: 'domcontentloaded' });
        const strip = page.locator('#task-strip');
        const directory = page.locator('#task-directory');
        await strip.waitFor();
        for (const task of ['Games', 'Leaders', 'Teams', 'Players', 'Explore']) {
            const button = strip.locator(`[data-open="${task}"]`);
            await button.focus();
            await page.keyboard.press('Enter');
            await directory.locator(`[data-task="${task}"] a`).first().waitFor();
            await page.keyboard.press('Escape');
            if (!await button.evaluate(el => el === document.activeElement)) throw Error(task + ' lost focus');
        }
        await page.waitForFunction(() => !document.querySelector('#site-search astro-island[ssr]'));
        const search = page.locator('#site-search-input');
        await search.fill('team stats');
        const team = page.locator('#site-search-group-tool').locator('..').getByRole('option', { name: /Team Leaders/ });
        await team.waitFor({ timeout: 6000 });
        if (!/^\/nfl\/leaders\/teams\?season=/.test(await team.getAttribute('href'))) throw Error('Wrong league for Team Leaders');
        await search.press('Escape');
        await page.setViewportSize({ width: 320, height: 640 });
        await strip.getByRole('button', { name: 'More' }).click();
        await directory.locator('a[href="/nfl/teams"]').waitFor();
        if (await directory.evaluate(el => el.scrollWidth > el.clientWidth)) throw Error('Directory clips on mobile');
        await directory.getByRole('button', { name: 'Close' }).click();
        if (!await strip.locator('a[href="/nfl"]').isVisible()) throw Error('Lost NFL scores');
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Mobile overflow');
    } finally {
        if (viewport) await page.setViewportSize(viewport);
    }
}
