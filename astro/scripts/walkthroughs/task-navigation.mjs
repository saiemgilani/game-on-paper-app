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
        const source = strip.locator('[data-open="Leaders"]');
        await source.focus();
        await page.keyboard.press('Control+k');
        if (!await search.evaluate(el => el === document.activeElement)) throw Error('Search shortcut lost focus');
        await search.fill('NFL 4th downs');
        const tools = page.locator('#site-search-group-tool').locator('..');
        const fourth = tools.getByRole('option', { name: /Fourth Downs/ });
        await fourth.waitFor({ timeout: 6000 });
        if (!/^\/nfl\/year\/\d{4}\/coaches\/fourth-downs/.test(await fourth.getAttribute('href'))) throw Error('Wrong fourth downs route');
        await search.press('Escape');
        if (!await source.evaluate(el => el === document.activeElement)) throw Error('No focus return from search');
        await search.fill('Stats RB NFL');
        const rusher = tools.getByRole('option', { name: /Rushing/ });
        await rusher.waitFor({ timeout: 6000 });
        if (!/^\/nfl\/year\/\d{4}\/players\/rushing/.test(await rusher.getAttribute('href'))) throw Error('Wrong rushing route');
        await search.press('Escape');
        await search.fill('team stats');
        const team = tools.getByRole('option', { name: /Team Leaders/ });
        await team.waitFor({ timeout: 6000 });
        if (!/^\/nfl\/leaders\/teams\?season=/.test(await team.getAttribute('href'))) throw Error('Wrong league for Team Leaders');
        await search.press('Escape');
        await strip.locator('[data-open="Players"]').focus();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.waitForFunction(() => document.activeElement === document.querySelector('#task-strip [data-open="Directory"]'));
        await page.setViewportSize({ width: 1280, height: 800 });
        await strip.locator('[data-open="Players"]').click();
        await directory.waitFor();
        await page.setViewportSize({ width: 320, height: 640 });
        await strip.locator('[data-open="Players"]').waitFor({ state: 'hidden' });
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.activeElement === document.querySelector('#task-strip [data-open="Directory"]'));
        await strip.getByRole('button', { name: 'More' }).click();
        await page.keyboard.press('Control+k');
        if (!await directory.evaluate(el => el.contains(document.activeElement))) throw Error('Shortcut stole modal focus');
        await directory.locator('a[href="/nfl/teams"]').waitFor();
        const players = directory.locator('[data-jump="Players"]');
        await players.focus();
        await page.keyboard.press('ArrowLeft');
        if (!await directory.locator('[data-jump="Teams"]').evaluate(el => el === document.activeElement)) throw Error('Lost the Teams shortcut');
        await page.keyboard.press('ArrowRight');
        if (!await players.evaluate(el => el === document.activeElement)) throw Error('Lost the Players shortcut');
        await players.click();
        if (!await directory.locator('[data-task="Players"] a').first().evaluate(el => el === document.activeElement)) throw Error('Player jump lost focus');
        if (await directory.evaluate(el => el.querySelector('[data-task="Players"] h3').getBoundingClientRect().top <
            el.querySelector('#task-title').parentElement.getBoundingClientRect().bottom)) throw Error('Sticky bar obscures Players');
        await directory.getByRole('button', { name: 'All tasks', exact: true }).click();
        if (!await players.evaluate(el => el === document.activeElement)) throw Error('No focus return to Players');
        await players.click();
        await page.keyboard.press('Escape');
        if (!await players.evaluate(el => el === document.activeElement)) throw Error('Escape lost the task shortcuts');
        const filter = directory.getByRole('searchbox');
        await filter.fill('NFL');
        await players.click();
        await page.keyboard.press('ArrowUp');
        if (!await players.evaluate(el => el === document.activeElement)) throw Error('ArrowUp skipped the task shortcuts');
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForFunction(() => document.activeElement === document.querySelector('[data-directory-filter] input'));
        if (await filter.inputValue() !== 'NFL') throw Error('Resize cleared the filter');
        await page.setViewportSize({ width: 320, height: 640 });
        await filter.fill('zzz-no-such-page');
        if (await directory.locator('a:visible').count()) throw Error('Directory filter left unmatched links visible');
        await filter.press('Escape');
        if (await filter.inputValue() || !await directory.isVisible()) throw Error('Escape must clear before closing');
        await filter.fill('Team Leaders NFL');
        await filter.press('Enter');
        if (!await directory.evaluate(el => el.contains(document.activeElement) && document.activeElement.textContent.includes('Team Leaders'))) {
            throw Error('Directory skipped the first matching link');
        }
        await page.keyboard.press('ArrowUp');
        if (!await filter.evaluate(el => el === document.activeElement)) throw Error('No focus return to directory filter');
        await filter.fill('team');
        await directory.locator('a[href="/nfl/teams"]').waitFor();
        await filter.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        const second = directory.locator('[data-task] a:visible').nth(1);
        if (!await second.evaluate(el => el === document.activeElement)) throw Error('Directory skipped a matching link');
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowUp');
        if (!await filter.evaluate(el => el === document.activeElement)) throw Error('Directory lost the search field');
        await filter.clear();
        if (await directory.evaluate(el => el.scrollWidth > el.clientWidth)) throw Error('Directory clips on mobile');
        await directory.getByRole('button', { name: 'Close' }).click();
        if (!await strip.locator('a[href="/nfl"]').isVisible()) throw Error('Lost NFL scores');
        if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw Error('Mobile overflow');
    } finally {
        if (viewport) await page.setViewportSize(viewport);
    }
}
