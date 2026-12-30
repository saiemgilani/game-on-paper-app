import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// ACC-2026-0360 ('bball-season-search'): basketball Season Search over player_season_box_rates, named one team at a
// time from player_season_stats. Real rows (fixtures/bball-season-search.json, captured 2026-12-12 from the Data API):
// NBA seasons of 2,400+ points and 500+ assists, and WBB seasons of 780+ points (one athlete there has no name row).
const fx = JSON.parse(readFileSync(new URL('./fixtures/bball-season-search.json', import.meta.url), 'utf8'));
const st = vi.hoisted(() => ({ pages: new Map<string, { count?: number; next?: string | null }>(), calls: [] as { table: string; q: Record<string, string>; timeoutMs?: number }[], league: 'nba', failSearch: false, failTeams: new Set<string>(), rows: null as unknown[] | null, inFlight: 0, maxInFlight: 0, delayMs: 0, lateDone: false }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_source: unknown, table: string, query: Record<string, string>, _ttl: number, _cache: boolean, timeoutMs?: number, check?: (page: { data: unknown[] }) => boolean) => {
        st.calls.push({ table, q: query, timeoutMs });
        if (table === 'player_season_box_rates') {
            if (st.failSearch) throw new Error('Data API down');
            const data = st.rows ?? fx[st.league].rows;
            if (check && !check({ data, ...st.pages.get('search') })) throw new Error('Invalid search response');
            return data;
        }
        if (table === 'player_season_stats') {
            st.maxInFlight = Math.max(st.maxInFlight, ++st.inFlight);
            try {
                if (st.delayMs) await new Promise((r) => setTimeout(r, st.delayMs));
                if (query.team_id === '7777') st.lateDone = true;
                if (st.failTeams.has(query.team_id)) throw new Error('timeout');
                const data = fx[st.league].teams[query.team_id] ?? [];
                if (check && !check({ data, ...st.pages.get(query.team_id) })) throw new Error('Incomplete team response');
                return data;
            } finally { st.inFlight--; }
        }
        throw new Error(`unexpected read ${table}`);
    },
}));

import { NAME_BUDGET_MS, NAME_TEAM_CAP, retrieveBballSeasonSearch } from '../src/resources/bballSeasonSearch';
import { BBALL_STAT_FILTERS, bballSeasonSearchLeague } from '../src/utils/bballSeasonSearch';
import { isPlusGatedPage } from '../src/utils/plus';
import { CACHE_KEY_PARAMS } from '../src/utils/cacheKey';
import { FLAGS } from '../src/utils/features';

beforeEach(() => { st.pages.clear(); st.calls = []; st.league = 'nba'; st.failSearch = false; st.failTeams = new Set(); st.rows = null; st.inFlight = 0; st.maxInFlight = 0; st.delayMs = 0; });

describe('the returned search contract', () => {
    const search = () => retrieveBballSeasonSearch('nba', { pts: 2400, ast: 500 });
    const [first, second] = fx.nba.rows;
    test('a short search with missing rows fails, a full top-200 page is intentional', async () => {
        st.pages.set('search', { count: fx.nba.rows.length + 1, next: null });
        expect(await search()).toBeNull();
        st.pages.set('search', { count: fx.nba.rows.length, next: 'more' });
        expect(await search()).toBeNull();
        expect(st.calls).toHaveLength(2);
        st.rows = Array.from({ length: 200 }, (_, i) => ({ ...first, athlete_id: first.athlete_id + i }));
        st.pages.set('search', { count: 200, next: 'more' });
        expect((await search())?.rows).toHaveLength(200);
    });
    test('incomplete team responses degrade only names, even below the row cap', async () => {
        // This team alone supplies the third name. The first two occur on several teams.
        const team = String(fx.nba.rows[2].team_id);
        for (const page of [{ next: 'more' }, { count: fx.nba.teams[team].length + 1, next: null }]) {
            st.pages.set(team, page);
            const found = (await search())!;
            expect(found.degraded).toBe(true);
            expect(found.rows[2].name).toBeNull();
            expect(found.rows[1].name).toBe('Russell Westbrook');
        }
    });
    test('every threshold must hold before names are fetched', async () => {
        for (const ast of [499, null, true, '500']) {
            st.rows = [{ ...first, ast }];
            expect(await search()).toBeNull();
        }
        expect(st.calls.every(({ table }) => table === 'player_season_box_rates')).toBe(true);
    });
    test('a later higher score invalidates the list, ties are allowed', async () => {
        st.rows = [second, first];
        expect(await search()).toBeNull();
        st.rows = [first, { ...second, pts: first.pts }];
        expect((await search())?.rows).toHaveLength(2);
    });
    test('a player-season cannot occupy two slots under different teams', async () => {
        st.rows = [first, { ...first, athlete_id: String(first.athlete_id), team_id: second.team_id }];
        expect(await search()).toBeNull();
    });
    test('invalid season and identity keys never turn into team lookups', async () => {
        for (const patch of [{ team_id: -1 }, { season: 2019.5 }, { athlete_id: [first.athlete_id] }]) {
            st.rows = [{ ...first, ...patch }];
            expect(await search()).toBeNull();
        }
        expect(st.calls).toHaveLength(3);
    });
    test('a conflicting name uses the ESPN fallback in either order without losing other players', async () => {
        const names = fx.nba.teams[first.team_id];
        const conflict = { athlete_id: first.athlete_id, athlete_display_name: 'Other player' };
        try {
            for (const order of [[conflict, ...names], [...names, conflict]]) {
                fx.nba.teams[first.team_id] = order;
                const found = (await search())!;
                expect(found.degraded).toBe(true);
                expect(found.rows[0].name).toBeNull();
                expect(found.rows[1].name).toBe('Russell Westbrook');
            }
        } finally { fx.nba.teams[first.team_id] = names; }
    });
});

describe('the reads', () => {
    test('one threshold read (each filter a __gte, the first descending, 200 rows), then one name read per team', async () => {
        const { rows, degraded } = (await retrieveBballSeasonSearch('nba', { pts: 2400, ast: 500 }))!;
        expect(degraded).toBe(false);
        expect(st.calls[0]).toMatchObject({ table: 'player_season_box_rates', q: { pts__gte: '2400', ast__gte: '500', order: '-pts', limit: '200', select: 'season,athlete_id,team_id,games,minutes,pts,reb,ast' } });
        const teams = st.calls.slice(1);
        expect(teams.map((c) => c.table)).toEqual(Array(teams.length).fill('player_season_stats'));
        expect(new Set(teams.map((c) => c.q.team_id))).toEqual(new Set(fx.nba.rows.map((r: any) => String(r.team_id))));
        expect(teams).toHaveLength(new Set(fx.nba.rows.map((r: any) => r.team_id)).size);  // one read per team, never twice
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
        const named = (list: typeof rows) => list.filter((r) => String(r.team_id) !== usc).map((r) => [r.season, r.athlete_id, r.name]);
        expect(named(again)).toEqual(named(rows));  // every other team's rows keep the very names they had
    });

    test('name reads run six at a time, each cut to what is left of one shared budget; past it the rest are skipped, degraded', async () => {
        st.rows = Array.from({ length: 30 }, (_, i) => ({ season: 2020, athlete_id: i + 1, team_id: 1000 + i, games: 1, minutes: 1, pts: 100 - i, reb: 0, ast: 0 }));
        st.delayMs = 20;
        let res = (await retrieveBballSeasonSearch('mbb', { pts: 1 }))!;
        expect(res.degraded).toBe(false);
        expect(st.maxInFlight).toBe(6);
        const reads = st.calls.filter((c) => c.table === 'player_season_stats');
        expect(reads).toHaveLength(30);
        expect(reads.every((c) => c.timeoutMs! > 0 && c.timeoutMs! <= NAME_BUDGET_MS)).toBe(true);
        // a budget the first wave uses up: the later teams are never read, and the list is degraded (not cached)
        st.calls = []; st.delayMs = 40;
        res = (await retrieveBballSeasonSearch('mbb', { pts: 1 }, 30))!;
        expect(res.degraded).toBe(true);
        expect(res.rows).toHaveLength(30);
        expect(st.calls.filter((c) => c.table === 'player_season_stats')).toHaveLength(6);
    });

    test('an expired timer closes the shared queue even when the wall clock still has a millisecond left', async () => {
        // Reproduce an early timer wake-up without relying on CI clock precision.
        vi.useFakeTimers();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
        try {
            st.league = 'wbb';
            st.delayMs = 40;
            const search = retrieveBballSeasonSearch('wbb', { pts: 780 }, 30);
            await vi.advanceTimersByTimeAsync(29);
            clock.mockReturnValue(1_029);
            await vi.advanceTimersByTimeAsync(1);
            const reads = () => st.calls.filter(c => c.table === 'player_season_stats');
            expect(reads()).toHaveLength(6);
            await vi.advanceTimersByTimeAsync(10);
            expect((await search)?.degraded).toBe(true);
            expect(reads()).toHaveLength(6);
            expect(st.maxInFlight).toBe(6);
        } finally {
            clock.mockRestore();
            vi.useRealTimers();
        }
    });

    test('the budget covers a whole read, not just its fetch: a read still running at the deadline is dropped, degraded', async () => {
        st.rows = [{ season: 2020, athlete_id: 1, team_id: 7777, games: 1, minutes: 1, pts: 100, reb: 0, ast: 0 }];
        fx.mbb = { rows: [], teams: { 7777: [{ athlete_id: 1, athlete_display_name: 'Late Name' }] } };
        st.lateDone = false;
        st.delayMs = 80;  // a slow KV or meta read: the mock never honors the timeout it is given
        try {
            const res = (await retrieveBballSeasonSearch('mbb', { pts: 1 }, 25))!;
            expect(st.lateDone).toBe(false);  // returned while the slow read was still running
            expect(res.degraded).toBe(true);
            expect(res.rows[0].name).toBeNull();
        } finally { delete fx.mbb; }
    });

    test('a team read at the 2000-row cap is truncated: it fails loud (degraded), its names unused', async () => {
        st.league = 'wbb';
        const team = String(fx.wbb.rows[0].team_id);
        const full = Array.from({ length: 2000 }, (_, i) => ({ athlete_id: 9_000_000 + i, athlete_display_name: `x${i}` }));
        const was = fx.wbb.teams[team];
        fx.wbb.teams[team] = full;
        try {
            const res = (await retrieveBballSeasonSearch('wbb', { pts: 780 }))!;
            expect(res.degraded).toBe(true);
            expect(res.rows.filter((r) => String(r.team_id) === team).every((r) => r.name === null)).toBe(true);
        } finally { fx.wbb.teams[team] = was; }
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
        expect(rows[0]).toContain('2018-19');
        expect(rows[0]).toContain('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500/hou.png&amp;w=100&amp;h=100');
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
        const unnamed = fx.wbb.rows.filter((r: any) => !Object.values(fx.wbb.teams).flat().some((t: any) => String(t.athlete_id) === String(r.athlete_id) && t.athlete_display_name));
        expect(unnamed).toHaveLength(1);
        expect(html.match(/ESPN athlete \d+/g)).toEqual([`ESPN athlete ${unnamed[0].athlete_id}`]);
        for (const row of bodyRows(html)) {
            expect(row).toMatch(/src="https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/ncaa\/500\/\d+\.png&amp;w=100&amp;h=100"/);
        }
    }, 60_000);

    test('wnba: a folded franchise and a relocated one show that season\'s team and logo, never a broken ESPN id', async () => {
        st.rows = [
            { season: 2005, athlete_id: 1, team_id: 4, games: 34, minutes: 1200, pts: 600, reb: 200, ast: 100 },   // Houston Comets
            { season: 2008, athlete_id: 2, team_id: 3, games: 34, minutes: 1100, pts: 550, reb: 150, ast: 90 },    // Detroit Shock
            { season: 2024, athlete_id: 3, team_id: 3, games: 40, minutes: 1300, pts: 525, reb: 300, ast: 120 },   // Dallas Wings
        ];
        const html = await render('wnba', '?pts=500');
        const rows = bodyRows(html);
        expect(rows).toHaveLength(3);
        expect(rows[0]).toContain('<span>HOU</span>');
        expect(rows[1]).toContain('<span>DET</span>');
        expect(rows[2]).toContain('<span>DAL</span>');
        expect(rows[0]).not.toContain('teamlogos/wnba/500/4.png');
        expect(rows[0]).toContain('2005');
        expect(html).toContain('Regular season games (the All-Star Game included), 2003 on.');
        // dark mode: each era's own logo, keyed by the season's logo key, never one rule per id for every era
        expect(rows[1]).toContain('team-logo-wnba-');
        const darkRules = [...html.matchAll(/img\.(team-logo-wnba-\w+)\{content:url\('([^']+)'\)\}/g)].map((m) => [m[1], m[2]]);
        expect(new Set(darkRules.map(([k]) => k)).size).toBe(darkRules.length);
        const keyOf = (row: string) => /team-logo-wnba-(\w+)/.exec(row)![1];
        expect(keyOf(rows[1])).not.toBe(keyOf(rows[2]));  // Detroit 2008 and Dallas 2024 share ESPN id 3, not a logo
        expect(darkRules.some(([k]) => k === `team-logo-wnba-${keyOf(rows[2])}`)).toBe(true);
        expect(html).not.toMatch(/img\.team-logo-3\s*\{/);
    }, 60_000);

    test('wnba: the 2000-02 Fire, which ESPN files under the 2026 Fire\'s 132052, reads POR then and PDX now', async () => {
        st.rows = [
            { season: 2002, athlete_id: 1, team_id: 132052, games: 32, minutes: 1000, pts: 500, reb: 100, ast: 50 },
            { season: 2026, athlete_id: 2, team_id: 132052, games: 40, minutes: 1100, pts: 500, reb: 120, ast: 60 },
        ];
        const rows = bodyRows(await render('wnba', '?pts=500'));
        expect(rows[0]).toContain('<span>POR</span>');
        expect(rows[1]).toContain('<span>PDX</span>');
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
