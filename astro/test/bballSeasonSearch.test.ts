import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// ACC-2026-0360 ('bball-season-search'): basketball Season Search over player_season_box_rates, named one team at a
// time from player_season_stats. Real rows (fixtures/bball-season-search.json, captured 2026-12-12 from the Data API):
// NBA seasons of 2,400+ points and 500+ assists, and WBB seasons of 780+ points (one athlete there has no name row).
const fx = JSON.parse(readFileSync(new URL('./fixtures/bball-season-search.json', import.meta.url), 'utf8'));
const st = vi.hoisted(() => ({ calls: [] as { table: string; q: Record<string, string> }[], league: 'nba', failSearch: false, failTeams: new Set<string>(), rows: null as unknown[] | null }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_source: unknown, table: string, query: Record<string, string>) => {
        st.calls.push({ table, q: query });
        if (table === 'player_season_box_rates') {
            if (st.failSearch) throw new Error('Data API down');
            return st.rows ?? fx[st.league].rows;
        }
        if (table === 'player_season_stats') {
            if (st.failTeams.has(query.team_id)) throw new Error('timeout');
            return fx[st.league].teams[query.team_id] ?? [];
        }
        throw new Error(`unexpected read ${table}`);
    },
}));

import { NAME_TEAM_CAP, retrieveBballSeasonSearch } from '../src/resources/bballSeasonSearch';
import { BBALL_STAT_FILTERS, bballSeasonSearchLeague } from '../src/utils/bballSeasonSearch';
import { isPlusGatedPage } from '../src/utils/plus';
import { CACHE_KEY_PARAMS } from '../src/utils/cacheKey';
import { FLAGS } from '../src/utils/features';

beforeEach(() => { st.calls = []; st.league = 'nba'; st.failSearch = false; st.failTeams = new Set(); st.rows = null; });

describe('the reads', () => {
    test('one threshold read (each filter a __gte, the first descending, 200 rows), then one name read per team', async () => {
        const { rows, degraded } = (await retrieveBballSeasonSearch('nba', { pts: 2400, ast: 500 }))!;
        expect(degraded).toBe(false);
        expect(st.calls[0]).toEqual({ table: 'player_season_box_rates', q: { pts__gte: '2400', ast__gte: '500', order: '-pts', limit: '200', select: 'season,athlete_id,team_id,games,minutes,pts,reb,ast' } });
        const teams = st.calls.slice(1);
        expect(teams.map((c) => c.table)).toEqual(Array(teams.length).fill('player_season_stats'));
        expect(new Set(teams.map((c) => c.q.team_id))).toEqual(new Set(fx.nba.rows.map((r: any) => String(r.team_id))));
        expect(teams[0].q).toMatchObject({ category: 'averages', stat_name: 'gamesPlayed', select: 'athlete_id,athlete_display_name' });
        expect(rows.map((r) => [r.season, r.name, r.pts])).toEqual([[2019, 'James Harden', 2830], [2017, 'Russell Westbrook', 2599], [2006, 'LeBron James', 2478], [2016, 'Stephen Curry', 2401]]);
    });

    test('a season no team read names keeps its row with no name; a failed team read only costs names', async () => {
        st.league = 'wbb';
        const { rows, degraded } = (await retrieveBballSeasonSearch('wbb', { pts: 780 }))!;
        expect(degraded).toBe(false);  // a name no team row has is not a failure
        expect(rows).toHaveLength(fx.wbb.rows.length);
        expect(rows.filter((r) => r.name === null)).toHaveLength(1);
        expect(rows.find((r) => r.athlete_id === 5175946 && r.season === 2024)?.name).toBe('JuJu Watkins');
        const usc = String(rows.find((r) => r.athlete_id === 5175946)!.team_id);
        st.calls = []; st.failTeams = new Set([usc]);
        const res = (await retrieveBballSeasonSearch('wbb', { pts: 780 }))!;
        expect(res.degraded).toBe(true);
        const again = res.rows;
        expect(again).toHaveLength(fx.wbb.rows.length);
        expect(again.filter((r) => String(r.team_id) === usc).every((r) => r.name === null)).toBe(true);
        expect(again.filter((r) => String(r.team_id) !== usc && r.name !== null).length).toBe(rows.filter((r) => String(r.team_id) !== usc && r.name !== null).length);
    });

    test('a failed search is null (the page says unavailable), never "no seasons"; no name read follows', async () => {
        st.failSearch = true;
        expect(await retrieveBballSeasonSearch('nba', { pts: 2000 })).toBeNull();
        expect(st.calls).toHaveLength(1);
    });

    test(`names come from at most ${NAME_TEAM_CAP} teams, the list's first`, async () => {
        st.rows = Array.from({ length: 60 }, (_, i) => ({ season: 2020, athlete_id: i + 1, team_id: 1000 + i, games: 1, minutes: 1, pts: 100 - i, reb: 0, ast: 0 }));
        await retrieveBballSeasonSearch('mbb', { pts: 1 });
        const teams = st.calls.filter((c) => c.table === 'player_season_stats').map((c) => c.q.team_id);
        expect(teams).toHaveLength(NAME_TEAM_CAP);
        expect(teams).toEqual(Array.from({ length: NAME_TEAM_CAP }, (_, i) => String(1000 + i)));
    });
});

describe('the cache policy (routes/statSearch.ts loadBballSeasonSearch)', () => {
    const load = async (query: string) => {
        const { loadBballSeasonSearch, STAT_SEARCH_CACHE } = await import('../src/routes/statSearch');
        const set = vi.fn();
        const headers = new Headers();
        const r = await loadBballSeasonSearch({ locals: {}, url: new URL(`https://gameonpaper.com/wbb/search/seasons${query}`), cache: { set }, response: { headers } } as any, 'wbb');
        return { r, set, headers, STAT_SEARCH_CACHE };
    };
    test('a whole list caches for the season boards\' day; a failed search or a failed name read is never cached', async () => {
        st.league = 'wbb';
        let x = await load('?pts=780');
        expect(x.set).toHaveBeenCalledWith(x.STAT_SEARCH_CACHE);
        expect(x.headers.get('Cache-Control')).toBeNull();
        expect(x.r.rows).toHaveLength(fx.wbb.rows.length);
        st.failTeams = new Set([String(fx.wbb.rows[0].team_id)]);
        x = await load('?pts=780');
        expect(x.set).toHaveBeenCalledWith(false);
        expect(x.headers.get('Cache-Control')).toBe('no-store');
        expect(x.r.rows).toHaveLength(fx.wbb.rows.length);
        st.failTeams = new Set(); st.failSearch = true;
        x = await load('?pts=780');
        expect(x.set).toHaveBeenCalledWith(false);
        expect(x.headers.get('Cache-Control')).toBe('no-store');
        expect(x.r.rows).toBeNull();
    });
});

describe('the gates', () => {
    test("the four league paths and nothing else; a Plus page while 'bball-season-search' is on; its filters key the cache", () => {
        for (const lg of ['nba', 'wnba', 'mbb', 'wbb']) {
            expect(bballSeasonSearchLeague(`/${lg}/search/seasons`)).toBe(lg);
            expect(bballSeasonSearchLeague(`/${lg}/search/seasons/`)).toBe(lg);
        }
        for (const p of ['/search/seasons', '/nfl/search/seasons', '/nba/search', '/nba/search/seasons/x', '/cfb/search/seasons']) expect(bballSeasonSearchLeague(p)).toBeNull();
        expect(FLAGS['bball-season-search']).toBe('preview');
        expect(isPlusGatedPage('/nba/search/seasons', { preview: true })).toBe(true);
        expect(isPlusGatedPage('/nba/search/seasons', {})).toBe(false);
        expect(isPlusGatedPage('/nba/search/seasons', { preview: true, flagOverrides: { 'bball-season-search': false } })).toBe(false);
        for (const k of Object.keys(BBALL_STAT_FILTERS)) expect(CACHE_KEY_PARAMS.has(k)).toBe(true);
    });
});

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const PAGES: Record<string, string> = { nba: '../src/pages/nba/search/seasons.astro', wnba: '../src/pages/wnba/search/seasons.astro', mbb: '../src/pages/mbb/search/seasons.astro', wbb: '../src/pages/wbb/search/seasons.astro' };
    async function render(lg: string, query: string) {
        const { default: Page } = await import(/* @vite-ignore */ PAGES[lg]);
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com/${lg}/search/seasons${query}`), locals: { preview: true, league: lg } as any });
    }
    const bodyRows = (html: string) => html.split('<tr').filter((r) => r.includes('<td'));

    test('nba: the four seasons in order, named, with their logos; the form keeps what was asked', async () => {
        const html = await render('nba', '?pts=2400&ast=500&bogus=1');
        const rows = bodyRows(html);
        expect(rows).toHaveLength(4);
        expect(rows[0]).toContain('James Harden');
        expect(rows[0]).toContain('https://a.espncdn.com/i/teamlogos/nba/500/10.png');
        expect(html).toContain('4 player-seasons, sorted by Pts.');
        expect(html).toMatch(/name="pts"[^>]*value="2400"/);
        expect(html).toMatch(/name="ast"[^>]*value="500"/);
        expect(html).toContain('action="/nba/search/seasons"');
        expect(st.calls[0].q).not.toHaveProperty('bogus__gte');
    }, 60_000);

    test('wbb: a season with no name shows its ESPN id; the college logos', async () => {
        st.league = 'wbb';
        const html = await render('wbb', '?pts=780');
        expect(bodyRows(html)).toHaveLength(fx.wbb.rows.length);
        expect(html.match(/ESPN athlete \d+/g)).toHaveLength(1);
        expect(html).toContain('https://a.espncdn.com/i/teamlogos/ncaa/500/');
    }, 60_000);

    test('no thresholds: the form alone and no read; a failed read says so', async () => {
        const blank = await render('mbb', '');
        expect(st.calls).toHaveLength(0);
        expect(blank).toContain('id="season-search"');
        expect(blank).not.toContain('season-search-count');
        st.failSearch = true;
        expect(await render('wnba', '?pts=500')).toContain('id="season-search-unavailable"');
    }, 60_000);
});
