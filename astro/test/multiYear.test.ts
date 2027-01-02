// Multi-year impact ('bball-multi-year-impact', routes/basketball/savedBoards.ts) on the shipped file: our own fits on the public
// nba_stats_possessions release through December 30, 2026 (python/tools/build_nba_multi_year.py).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { prepareMultiYear, savedMultiYear, MULTI_YEAR_PAGE, MULTI_YEAR_WINDOWS, type MultiYearParams } from '../src/routes/basketball/savedBoards';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); });
const ON = bballOnly('bball-multi-year-impact');
const prepare = async (search = '', flagOverrides: Record<string, boolean> = ON) => {
    const astro: any = { locals: { preview: true, flagOverrides }, url: new URL(`https://gameonpaper.com/nba/players/multi-year${search}`), response: { headers: new Headers() }, cache: { set: vi.fn() } };
    return { result: await prepareMultiYear(astro) as MultiYearParams, cache: astro.cache.set };
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const render = async (search = '', flagOverrides: Record<string, boolean> = ON) => {
    const { default: Page } = await import('../src/pages/nba/players/multi-year.astro');
    return withoutRoot(await container.renderToString(Page as any, { request: new Request(`https://gameonpaper.com/nba/players/multi-year${search}`), locals: { league: 'nba', preview: true, flagOverrides } as any }));
};
const table = (html: string) => html.slice(html.indexOf('id="multi-year-table"'), html.indexOf('</table>', html.indexOf('id="multi-year-table"')));
const canonical = (html: string) => html.match(/<link rel="canonical" href="([^"]*)"/)![1].replace(/&(amp|#38);/g, '&');

describe('the shipped file', () => {
    test('every window keeps its floor and its seasons, one row a player, and offense plus defense is the rating', async () => {
        const { rows, windows, season, through } = await savedMultiYear();
        expect([season, through]).toEqual([2027, '2026-12-30']);
        for (const w of MULTI_YEAR_WINDOWS) {
            const all = rows.filter((r) => r.window === w);
            expect(new Set(all.map((r) => r.id)).size, w).toBe(all.length);
            for (const r of all) {
                expect(r.possessions, `${w} ${r.name}`).toBeGreaterThanOrEqual(windows[w].floor);
                expect(windows[w].first <= r.first && r.first <= r.last && r.last <= season, `${w} ${r.name}`).toBe(true);
                // each is rounded to two places on its own
                expect(Math.abs(r.offense + r.defense - r.rating), `${w} ${r.name}`).toBeLessThan(0.0151);
                expect(Math.min(r.error, r.offenseError, r.defenseError), `${w} ${r.name}`).toBeGreaterThan(0);
            }
        }
    });
});

describe('the board', () => {
    test('the leaders and how many are too close to them, worked out apart from the page', async () => {
        const top = async (search: string) => { const { result: r } = await prepare(search); return [r.rows.slice(0, 3).map((x) => x.name), r.near]; };
        expect(await top('')).toEqual([['Victor Wembanyama', 'Shai Gilgeous-Alexander', 'Nikola Jokić'], 0]);
        expect(await top('?window=all')).toEqual([['Nikola Jokić', 'Victor Wembanyama', 'Kevin Garnett'], 2]);
        expect(await top('?window=all&sort=defense&active=1')).toEqual([['Victor Wembanyama', 'Rudy Gobert', 'Alex Caruso'], 1]);
        expect(await top('?window=five&sort=offense')).toEqual([['Nikola Jokić', 'Stephen Curry', 'Shai Gilgeous-Alexander'], 2]);
        expect(await top('?window=recent')).toEqual([['Victor Wembanyama', 'Nikola Jokić', 'Kawhi Leonard'], 3]);
    });
    test('unknown values fall back, a page past the end is the last, and the numbers carry on from page to page', async () => {
        expect((await prepare('?window=ten&sort=name&active=yes&page=x')).result).toMatchObject({ window: 'three', sort: 'rating', active: false, page: 1, pages: 4, offset: 0, first: 2025, floor: 3000 });
        for (const page of ['0', '-3', '1.5']) expect((await prepare(`?page=${page}`)).result.page, page).toBe(1);
        const last = (await prepare('?page=99')).result;
        expect(last).toMatchObject({ page: 4, offset: 300 });
        expect(last.rows).toHaveLength(71);
        const seen = (await Promise.all([1, 2, 3, 4].map((p) => prepare(`?page=${p}`)))).flatMap(({ result }) => result.rows.map((r) => r.id));
        expect(new Set(seen).size).toBe(371);
        // the leader is the board's, not the page's
        expect(last).toMatchObject({ leader: 'Victor Wembanyama', near: (await prepare()).result.near });
        expect((await prepare('?active=1&window=all')).result.rows.every((r) => r.last === 2027)).toBe(true);
    });
    test('off it is the 404 and not cached; a reader without Plus, once it opens, gets the card and no rows', async () => {
        const off = await prepare('', bballOnly('bball-daily'));
        expect(off.result).toEqual({ notFound: true });
        expect(off.cache).toHaveBeenCalledWith(false);
        await expect(render('', bballOnly('bball-daily'))).rejects.toThrow('/404');
        const locked = await render('?window=all', { ...ON, 'gop-plus': true });
        expect(locked).toContain("See each player's impact over several seasons at once with Game on Paper Plus.".replace("'", '&#39;'));
        expect(locked).not.toContain('data-player=');
        expect(locked).not.toContain('Wembanyama');
    });
});

describe('the page', () => {
    test('one hundred rows, its words, links and canonical', async () => {
        const html = await render(), t = table(html);
        expect(html).toContain('Multi-Year Impact, Last Three Seasons');
        expect(html).toContain('Every possession since 2024-25 counts the same.');
        expect(html).toContain('Through December 30, 2026, regular season and playoffs.');
        expect(html).toContain('Players need 3,000 possessions on offense');
        expect(html).toContain('Page 1 of 4');
        expect(html).not.toContain('rel="prev"');
        expect(t.match(/<tr data-player=/g)).toHaveLength(MULTI_YEAR_PAGE);
        expect(t.match(/ ± /g)).toHaveLength(MULTI_YEAR_PAGE);
        expect(t).toMatch(/aria-sort="descending"[^>]*><a[^>]*>Rating</);
        expect(t).not.toMatch(/NaN|undefined|null|Infinity/);
        expect(canonical(html)).toBe('https://gameonpaper.com/nba/players/multi-year');
    });
    test('the weighted window says how fast play fades; a sorted side shows its own error; a view keeps the others', async () => {
        const html = await render('?window=recent&sort=defense&active=1&page=2'), t = table(html);
        expect(html).toContain('Seasons since 2018-19, with recent play counting most: a possession counts half as much once it is 18 months old.');
        expect(html).toMatch(/too close to [^<]+ to call on defense\./);
        expect(t.match(/ ± /g)).toHaveLength(MULTI_YEAR_PAGE);
        expect(t).toMatch(/aria-sort="descending"[^>]*><a[^>]*>Defense</);
        expect(t).toContain('>101</span>');
        // sort and filter reorder one window's players, so they share its canonical page
        expect(canonical(html)).toBe('https://gameonpaper.com/nba/players/multi-year?window=recent&page=2');
        const tab = html.match(/<a[^>]*href="([^"]*)"[^>]*aria-label="All seasons"/)![1].replace(/&(amp|#38);/g, '&');
        expect(tab).toBe('/nba/players/multi-year?window=all&sort=defense&active=1');
    });
    test('a career over the turn of the century keeps four digits', async () => {
        const t = table(await render('?window=all&page=14'));
        expect(table(await render('?window=all'))).toContain('1996-2016'); // Kevin Garnett
        expect(t + table(await render('?window=all&page=8'))).not.toMatch(/\b\d{4}-0\d{3}\b/);
    });
});
