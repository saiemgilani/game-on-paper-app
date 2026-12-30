/**
 * 'gop-plus' "My teams" on the real scoreboard render (fixtures/README.md: cfb/scoreboard-2026-w13.json,
 * nfl/scoreboard-20261129.json). The page pays for the bar and one script tag only: the cards are byte-for-byte the
 * flag-off cards, and the browser reads each game's teams, and the dialog's list, from the logos already on the page.
 * Off, nothing Plus-related is rendered at all.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { applyMyTeams, initMyTeams, listKey } from '../src/utils/myTeams';
import { cleanAbbreviation } from '../src/utils/misc';
import { initGamePins } from '../src/utils/gamePins';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const FIXTURES = { cfb: 'cfb/scoreboard-2026-w13.json', nfl: 'nfl/scoreboard-20261129.json' } as const;
const events = (league: 'cfb' | 'nfl') =>
    JSON.parse(readFileSync(new URL(`./fixtures/${FIXTURES[league]}`, import.meta.url), 'utf8')).content.sbData.events;

async function scoreboard(league: 'cfb' | 'nfl', locals: Record<string, unknown>, games: unknown[] = events(league)) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/`),
        locals: { ...(league === 'nfl' ? { league } : {}), ...locals } as any,
    });
    return html.replace(/ uid="[^"]*"/g, '');  // Astro's island ids are random per render
}
test.each(['cfb', 'nfl'] as const)('%s foreground sync preserves queued pin edits and another tab’s pins', async league => {
    const html = await scoreboard(league, { preview: true, flagOverrides: { 'gop-plus': false } });
    const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/#game-pins' });
    const doc = window.document;
    const key = 'gop:pins:' + league + ':2026';
    const queue: (() => void)[] = [];
    Object.defineProperty(window.navigator, 'locks', { value: {
        request: (name: string, _options: LockOptions, write: () => void) => new Promise<void>(resolve => {
            expect(name).toBe(key);
            queue.push(() => { write(); resolve(); });
        }),
    } });
    initGamePins(doc, () => window.localStorage);
    const boxes = doc.querySelectorAll<HTMLInputElement>('#game-pins input[type="checkbox"]');
    const ids = [...doc.querySelectorAll<HTMLAnchorElement>('.game-compact-list a.game-banner')]
        .map(link => link.pathname.split('/').at(-1));
    boxes[0].click();
    boxes[1].click();
    expect(queue).toHaveLength(2);
    window.localStorage.setItem(key, JSON.stringify([ids[2]]));
    Object.defineProperty(doc, 'visibilityState', { value: 'visible' });
    doc.dispatchEvent(new window.Event('visibilitychange'));
    expect(boxes[0].checked).toBe(true);
    queue.shift()!();
    expect(boxes[1].checked).toBe(true);
    queue.shift()!();
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual([ids[2], ids[0], ids[1]]);
    expect(boxes[2].checked).toBe(true);
    window.localStorage.clear();
    doc.dispatchEvent(new window.Event('visibilitychange'));
    expect(boxes[0].checked).toBe(false);
    window.localStorage.setItem(key, JSON.stringify([ids[1]]));
    doc.dispatchEvent(new window.Event('resume'));
    expect(boxes[1].checked).toBe(true);
    window.close();
}, 60_000);

test.each(['cfb', 'nfl'] as const)('%s lock loss on resume preserves the order of pending edits', async league => {
    const html = await scoreboard(league, { preview: true, flagOverrides: { 'gop-plus': false } });
    const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/#game-pins' });
    const doc = window.document;
    const key = 'gop:pins:' + league + ':2026';
    let first: (() => void) | undefined;
    Object.defineProperty(window.navigator, 'locks', { value: {
        request: (_: string, _options: LockOptions, write: () => void) => {
            if (first) return Promise.reject(new Error('lock unavailable'));
            return new Promise<void>(resolve => { first = () => { write(); resolve(); }; });
        },
    } });
    initGamePins(doc, () => window.localStorage);
    const check = doc.querySelector<HTMLInputElement>('#game-pins input[type="checkbox"]')!;
    check.click();
    check.click();
    const second = doc.querySelectorAll<HTMLAnchorElement>('.game-compact-list a.game-banner')[1];
    const other = JSON.stringify([second.pathname.split('/').at(-1)]);
    window.localStorage.setItem(key, other);
    doc.dispatchEvent(new window.Event('resume'));
    await Promise.resolve();
    expect(doc.querySelector('[data-notice]')!.textContent).toContain('until reload');
    if (!first) throw new Error('First pin edit was never queued');
    first();
    expect(check.checked).toBe(false);
    const links = doc.querySelectorAll<HTMLAnchorElement>('#game-pins ul a');
    expect(links).toHaveLength(1);
    expect(links[0].pathname).toBe(second.pathname);
    expect(window.localStorage.getItem(key)).toBe(other);
    window.close();
}, 60_000);

test.each(['cfb', 'nfl'] as const)('%s browser pins and pin search work without My teams or a subscription', async league => {
    const html = await scoreboard(league, { preview: true, flagOverrides: { 'gop-plus': false } });
    const { window } = new JSDOM(html, { url: 'https://gameonpaper.com' + (league === 'cfb' ? '/' : '/nfl') + '#game-pins' });
    const doc = window.document;
    const key = 'gop:pins:' + league + ':2026';
    const selectors = '.game-compact-list a.game-banner';
    const original = [...doc.querySelectorAll<HTMLAnchorElement>(selectors)].map(a => a.href);
    expect(original.map(href => href.split('/').at(-1)).sort())
        .toEqual(events(league).map((game: { id: string }) => game.id).sort());
    expect(doc.querySelector('#my-teams')).toBeNull();
    initGamePins(doc, () => window.localStorage);
    const root = doc.querySelector('#game-pins')!;
    const boxes = root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(new Set(original).size);
    boxes[0].click();
    expect(JSON.parse(window.localStorage.getItem(key)!)).toEqual([original[0].split('/').at(-1)]);
    const filter = root.querySelector<HTMLInputElement>('input[type="search"]')!;
    filter.value = boxes[0].parentElement!.textContent!.split(' ')[0];
    filter.dispatchEvent(new window.Event('input'));
    expect(boxes[0].parentElement!.hidden).toBe(false);
    expect(root.querySelectorAll('label[hidden]').length).toBeGreaterThan(0);
    // A phone may have missed another tab's storage event while suspended.
    const visibility = (value: DocumentVisibilityState) => {
        Object.defineProperty(doc, 'visibilityState', { configurable: true, value });
        doc.dispatchEvent(new window.Event('visibilitychange'));
    };
    window.localStorage.setItem(key, JSON.stringify([original[1].split('/').at(-1)]));
    visibility('hidden');
    expect(boxes[0].checked).toBe(true);
    visibility('visible');
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].checked).toBe(true);
    expect(root.querySelector<HTMLAnchorElement>('li a')?.href).toBe(original[1]);
    expect(filter.value).not.toBe('');
    expect([...doc.querySelectorAll<HTMLAnchorElement>(selectors)].map(a => a.href)).toEqual(original);
    window.close();
}, 60_000);

test.each(['cfb', 'nfl'] as const)('%s My teams narrows the picker without hiding pins or limiting search', async league => {
    const html = await scoreboard(league, { preview: true });
    const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/#game-pins' });
    const doc = window.document;
    const banners = [...doc.querySelectorAll<HTMLAnchorElement>('.game-compact-list a.game-banner')];
    const saved = events(league)[0].competitions[0].competitors[0].id;
    window.localStorage.setItem(listKey(league), JSON.stringify([String(saved)]));
    initGamePins(doc, () => window.localStorage);
    initMyTeams(doc, () => window.localStorage, async () => { throw new Error('offline'); });
    const picker = doc.querySelector('#game-pins')!;
    const boxes = [...picker.querySelectorAll<HTMLInputElement>('fieldset input')];
    const mine = doc.querySelector<HTMLButtonElement>('[data-my-teams-view="mine"]')!;
    mine.click();
    await Promise.resolve();
    const outside = banners.findIndex(a => a.hidden);
    expect(outside).toBeGreaterThanOrEqual(0);
    expect(boxes[outside].parentElement!.hidden).toBe(true);
    const search = picker.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = boxes[outside].parentElement!.textContent!.split(' ')[0];
    search.dispatchEvent(new window.Event('input'));
    expect(boxes[outside].parentElement!.hidden).toBe(false);
    boxes[outside].click();
    search.value = '';
    search.dispatchEvent(new window.Event('input'));
    expect(boxes[outside].parentElement!.hidden).toBe(false);
    expect(banners[outside].hidden).toBe(true);
    expect(picker.querySelector('li a')?.getAttribute('href')).toBe(banners[outside].getAttribute('href'));
    expect(JSON.parse(window.localStorage.getItem(listKey(league))!)).toEqual([String(saved)]);
    doc.querySelector<HTMLButtonElement>('[data-my-teams-view="all"]')!.click();
    await Promise.resolve();
    expect(picker.querySelectorAll('label[hidden]')).toHaveLength(0);
    window.close();
}, 60_000);

const gz = (s: string) => gzipSync(s, { level: 9 }).length;
// what My teams adds: the bar, and the module script tag for utils/myTeams.ts
const BAR = /<div id="my-teams"[\s\S]*?<\/div>\s*<\/div>/;
const SCRIPT = /<script type="module" src="[^"]*MyTeamsFilter[^"]*"><\/script>/;
const PLUS_MARKERS = ['my-teams', 'MyTeamsFilter', 'data-team-ids', 'data-teams', 'data-my-team', 'gop:myteams'];

describe("'gop-plus' off: nothing Plus-related is rendered", () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`${league}: the public scoreboard, and a preview viewer with the flag overridden off`, async () => {
            for (const locals of [{}, { preview: true, flagOverrides: { 'gop-plus': false } }]) {
                const html = await scoreboard(league, locals);
                expect(html).toContain('team-logo-');  // the games did render
                for (const m of PLUS_MARKERS) expect(html, `${league} ${JSON.stringify(locals)}`).not.toContain(m);
            }
        }, 60_000);
    }
});

describe("'gop-plus' on: the bar and one script tag, nothing per game or per team", () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`${league}: the page minus the bar and its script is the flag-off page, byte for byte`, async () => {
            // 'plus-gold-logo' (the Header's Plus shield) also needs 'gop-plus': off on both sides, so only the bar differs
            const on = await scoreboard(league, { preview: true, flagOverrides: { 'plus-gold-logo': false } });
            const off = await scoreboard(league, { preview: true, flagOverrides: { 'gop-plus': false, 'plus-gold-logo': false } });
            expect(on).toMatch(BAR);
            expect(on).toMatch(SCRIPT);
            expect(on.match(/id="my-teams"/g)).toHaveLength(1);
            expect(on.replace(BAR, '').replace(SCRIPT, '')).toBe(off);
            // a fixed cost: about 200 bytes gzipped here (the script tag's dev path is longer than a built /_astro one)
            expect(gz(on) - gz(off)).toBeLessThan(350);
        }, 60_000);
    }

    test('no real team on the page (no games, or only TBD placeholders): no bar', async () => {
        const tbd = structuredClone(events('cfb')[0]);
        for (const c of tbd.competitions[0].competitors) { c.id = '0'; c.team.abbreviation = 'TBD'; }
        for (const games of [[], [tbd]]) {
            const html = await scoreboard('cfb', { preview: true }, games);
            for (const m of PLUS_MARKERS) expect(html).not.toContain(m);
        }
    }, 60_000);
});

// ACC-2026-0360 ('bball-my-teams'): the same bar on the basketball scoreboard (NbaScoreboardRoute), a real NBA day
const NBA_DAY = () => JSON.parse(readFileSync(new URL('./fixtures/nba/scoreboard-20250115.json', import.meta.url), 'utf8')).content.sbData.events;
async function nbaScoreboard(locals: Record<string, unknown>, games: unknown[] = NBA_DAY(), league = 'nba') {
    const { default: Route } = await import('../src/components/routes/NbaScoreboardRoute.astro');
    const data = { day: '2025-01-15', isLive: false, degraded: false, stale: false, games, today: '2025-01-16', nav: { prev: '2025-01-14', next: '2025-01-16', label: 'Wednesday, January 15' } };
    const html = await container.renderToString(Route, { props: { data }, request: new Request(`https://gameonpaper.com/${league}/scoreboard?date=2025-01-15`), locals: { league, ...locals } as any });
    return html.replace(/ uid="[^"]*"/g, '');
}
const BB_BAR = /<div data-flag="bball-my-teams">\s*<div id="my-teams"[\s\S]*?<\/div>\s*<\/div>\s*<\/div>/;

describe("basketball ('bball-my-teams'): the bar only with 'gop-plus' and its own flag, the cards untouched", () => {
    test('either flag off: nothing Plus-related; both on: the page minus the bar and its script is the flag-off page', async () => {
        const off = await nbaScoreboard({ preview: true, flagOverrides: { 'bball-my-teams': false } });
        expect(off).toContain('team-logo-');
        for (const html of [off, await nbaScoreboard({ preview: true, flagOverrides: { 'gop-plus': false } }), await nbaScoreboard({})]) {
            for (const m of PLUS_MARKERS) expect(html).not.toContain(m);
        }
        const on = await nbaScoreboard({ preview: true });
        expect(on).toMatch(SCRIPT);
        const noScript = on.replace(SCRIPT, ''); // the script renders inside the wrapper
        expect(noScript).toMatch(BB_BAR);
        expect(noScript.replace(BB_BAR, '')).toBe(off);
    }, 60_000);

    test('no game on the day: no bar', async () => {
        const html = await nbaScoreboard({ preview: true }, []);
        for (const m of PLUS_MARKERS) expect(html).not.toContain(m);
    }, 60_000);

    test('the dialog lists the day\'s teams from their logos, and a saved team filters the cards to its games', async () => {
        const html = await nbaScoreboard({ preview: true });
        const dom = new JSDOM(html, { url: 'https://gameonpaper.com/nba/scoreboard' });
        const { document, localStorage, HTMLDialogElement } = dom.window;
        (HTMLDialogElement.prototype as any).showModal = function () { /* jsdom has no dialogs */ };
        initMyTeams(document, () => localStorage, async () => new Response('{}', { status: 401 }));
        const bar = document.getElementById('my-teams')!;
        expect(bar.dataset.league).toBe('nba');
        (bar.querySelector('[data-my-teams-edit]') as any).click();
        const sheet = document.getElementById('my-teams-sheet') as any;
        const games: any[] = NBA_DAY();
        const ids = new Set(games.flatMap((g) => g.competitions[0].competitors.map((c: any) => String(c.id))));
        const listed = [...sheet.querySelectorAll('[data-my-team]')].map((i: any) => i.value);
        expect(new Set(listed)).toEqual(ids);
        const pick = listed[0];
        (sheet.querySelector(`[data-my-team][value="${pick}"]`) as any).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new dom.window.Event('close'));
        expect(JSON.parse(localStorage.getItem(listKey('nba'))!)).toEqual([pick]);
        const visible = [...document.querySelectorAll('.col-xl-3')].filter((e: any) => !e.hidden);
        expect(visible).toHaveLength(games.filter((g) => g.competitions[0].competitors.some((c: any) => String(c.id) === pick)).length);
        for (const g of visible) expect(g.querySelector(`img.team-logo-${pick}`)).not.toBeNull();
    }, 60_000);

    test('college boards group by status: a section left with no game showing hides with its jump link, and comes back with All games', async () => {
        const day: any[] = JSON.parse(readFileSync(new URL('./fixtures/mbb/scoreboard-20250222-top25.json', import.meta.url), 'utf8')).content.sbData.events;
        // a mixed day: the first three games upcoming, the rest final
        for (const g of day.slice(0, 3)) { g.status = { ...g.status, type: { ...g.status?.type, state: 'pre' } }; g.competitions[0].status = { ...g.competitions[0].status, type: { ...g.competitions[0].status?.type, state: 'pre' } }; }
        const html = await nbaScoreboard({ preview: true }, day, 'mbb');
        const { document } = new JSDOM(html, { url: 'https://gameonpaper.com/mbb/scoreboard' }).window;
        expect(document.getElementById('my-teams')!.dataset.league).toBe('mbb');
        const sec = (id: string) => document.getElementById(id) as any;
        const link = (id: string) => document.querySelector(`a[href="#${id}"]`) as any;
        const nav = link('upcoming').closest('nav');
        expect([sec('upcoming').hidden, sec('final').hidden]).toEqual([false, false]);
        // a team that plays only upcoming: Final and its link hide, Upcoming and its link stay
        const finals = new Set(day.slice(3).flatMap((g) => g.competitions[0].competitors.map((c: any) => String(c.id))));
        const team = day[0].competitions[0].competitors.map((c: any) => String(c.id)).find((id: string) => !finals.has(id));
        expect(team).toBeDefined();
        expect(applyMyTeams(document, new Set([team]), true)).toBe(1);
        expect([sec('upcoming').hidden, link('upcoming').hidden]).toEqual([false, false]);
        expect([sec('final').hidden, link('final').hidden]).toEqual([true, true]);
        expect(nav.hidden).toBe(false);
        // no game left anywhere: every section, every link and the bar itself
        expect(applyMyTeams(document, new Set(['no-such-team']), true)).toBe(0);
        expect([sec('upcoming').hidden, sec('final').hidden, link('upcoming').hidden, link('final').hidden, nav.hidden]).toEqual([true, true, true, true, true]);
        applyMyTeams(document, new Set(), false);
        expect([sec('upcoming').hidden, sec('final').hidden, link('upcoming').hidden, link('final').hidden, nav.hidden]).toEqual([false, false, false, false, false]);
    }, 60_000);
});

describe('the dialog and the filter, run on the rendered scoreboard', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`${league}: the list is every team on the page, from its logos; a saved team filters cards and phone rows`, async () => {
            const html = await scoreboard(league, { preview: true });
            const dom = new JSDOM(html, { url: 'https://gameonpaper.com/' });
            const { document, localStorage, HTMLDialogElement } = dom.window;
            (HTMLDialogElement.prototype as any).showModal = function () { /* jsdom has no dialogs */ };
            initMyTeams(document, () => localStorage, async () => new Response('{}', { status: 401 }));

            const bar = document.getElementById('my-teams')!;
            expect(bar.style.visibility).toBe('');
            const sheet = document.getElementById('my-teams-sheet') as any;
            expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(0);  // built on first open
            (bar.querySelector('[data-my-teams-edit]') as any).click();

            const games: any[] = events(league);
            const expected = [...new Map(games.flatMap((g) => g.competitions[0].competitors)
                .filter((c: any) => c.id && String(c.id) !== '0' && c.team?.abbreviation !== 'TBD')
                .map((c: any) => [String(c.id), cleanAbbreviation(c.team)])).entries()]
                .sort((a, b) => a[1].localeCompare(b[1]));
            const labels = [...sheet.querySelectorAll('label')].map((l: any) => [l.querySelector('input').value, l.textContent.trim()]);
            expect(labels).toEqual(expected);
            for (const img of sheet.querySelectorAll('img')) {
                // the page's own logo: same team-logo-<id> class (dark-mode swap) and the src the card already loaded
                expect(document.querySelector(`.game-banner img.${img.className}, .col-xl-3 img.${img.className}`)!.getAttribute('src')).toBe(img.getAttribute('src'));
            }

            const [pick] = expected[0];
            (sheet.querySelector(`[data-my-team][value="${pick}"]`) as any).checked = true;
            sheet.returnValue = 'save';
            sheet.dispatchEvent(new dom.window.Event('close'));
            expect(JSON.parse(localStorage.getItem(listKey(league))!)).toEqual([pick]);

            const playing = games.filter((g) => g.competitions[0].competitors.some((c: any) => String(c.id) === pick)).length;
            const visible = (sel: string) => [...document.querySelectorAll(sel)].filter((e: any) => !e.hidden);
            expect(visible('.row.mb-3 > .col-xl-3')).toHaveLength(playing);
            expect(visible('.game-compact-list > .game-banner')).toHaveLength(playing);
            for (const g of [...visible('.col-xl-3'), ...visible('.game-banner')]) expect(g.querySelector(`img.team-logo-${pick}`)).not.toBeNull();
            expect(document.querySelectorAll('.row.mb-3 > .col-xl-3')).toHaveLength(games.length);
        }, 60_000);
    }
});
