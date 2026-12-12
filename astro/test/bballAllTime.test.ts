import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// ACC-2026-0360 ('bball-all-time'): the basketball all-time boards over the Data API's {lg}.player_career_box (sdv-db
// #404). The table is not loaded on the API yet (its route answers 503 "not loaded yet" until the deploy), so these rows
// are SYNTHETIC, shaped as sdv-db docs/api.md "Career box" describes them; replace them with a capture once it is live.
const st = vi.hoisted(() => ({ calls: [] as { table: string; q: Record<string, string>; timeoutMs?: number }[], rows: [] as unknown[], fail: null as Error | null }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_source: unknown, table: string, query: Record<string, string>, _ttl: number, _strict: boolean, timeoutMs?: number) => {
        st.calls.push({ table, q: query, timeoutMs });
        if (table !== 'player_career_box') throw new Error(`unexpected read ${table}`);
        if (st.fail) throw st.fail;
        return st.rows;
    },
}));

import { CAREER_SELECT, retrieveBballCareers } from '../src/resources/bballCareers';
import { BBALL_ALL_TIME_CATEGORIES, BBALL_ALL_TIME_LIMIT, bballAllTimeLeague } from '../src/utils/bballAllTime';
import { isPlusGatedPage, plusTeaserPage, PLUS_TEASER_ROWS } from '../src/utils/plus';
import { FLAGS } from '../src/utils/features';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { SDVRequestError } from '../src/resources/sdv';

type Row = Record<string, number | string | null>;
const career = (id: number, name: string | null, over: Partial<Row> = {}): Row => ({
    athlete_id: id, athlete_display_name: name, first_season: 2004, last_season: 2026, seasons: 23, team_id: 13,
    games: 1500, minutes: 55000, pts: 40000, reb: 11000, ast: 11000,
    pts_pg: 27.1, reb_pg: 7.5, ast_pg: 7.4, pts_per36: 26.2, reb_per36: 7.2, ast_per36: 7.2, ...over,
});
const NBA = [
    career(1966, 'LeBron James'),
    career(3202, 'Kevin Durant', { pts: 31000, team_id: 21, first_season: 2008 }),
    career(3975, 'Stephen Curry', { pts: 25000, team_id: 9, first_season: 2010 }),
    career(110, 'Kobe Bryant', { pts: 25000, team_id: 13, first_season: 2002, last_season: 2016 }),   // tied with Curry
    career(1, 'Player Five', { pts: 20000 }),
    career(2, 'Player Six', { pts: 19000 }),
    career(3, 'Player Seven', { pts: 18000 }),
    career(4, null, { pts: 17000, team_id: null }),   // no name line, no team
];

beforeEach(() => { st.calls = []; st.rows = NBA; st.fail = null; });

describe('the read', () => {
    test('one read of player_career_box: the board column descending, the top 100, every column the table shows', async () => {
        const rows = await retrieveBballCareers('nba', 'pts');
        expect(st.calls).toHaveLength(1);
        expect(st.calls[0]).toMatchObject({ table: 'player_career_box', q: { order: '-pts', limit: String(BBALL_ALL_TIME_LIMIT), select: CAREER_SELECT } });
        expect(st.calls[0].timeoutMs).toBeGreaterThan(0);
        expect(rows!.map((r) => r.athlete_display_name)).toEqual(NBA.map((r) => r.athlete_display_name));
    });

    test('a rate board drops the careers under 500 minutes, which the route sorts last with a null rate', async () => {
        st.rows = [career(1, 'A', { pts_pg: 30.1 }), career(2, 'B', { pts_pg: 22 }), career(3, 'Short Career', { minutes: 120, pts_pg: null })];
        const rows = await retrieveBballCareers('wbb', 'pts_pg');
        expect(st.calls[0].q.order).toBe('-pts_pg');
        expect(rows!.map((r) => r.athlete_display_name)).toEqual(['A', 'B']);
    });

    test("a failed read is null (the page says unavailable), never an empty board: the 503 the route answers before the table loads", async () => {
        st.fail = new SDVRequestError(503, 'nba/player_career_box', 'player_career_box is not loaded yet');
        expect(await retrieveBballCareers('nba', 'pts')).toBeNull();
        st.fail = new Error('timeout');
        expect(await retrieveBballCareers('mbb', 'reb')).toBeNull();
    });
});

describe('the cache policy (routes/allTime.ts loadBballAllTime)', () => {
    const load = async (league: 'nba' | 'wbb', category: string) => {
        const { loadBballAllTime, ALL_TIME_CACHE } = await import('../src/routes/allTime');
        const set = vi.fn();
        const headers = new Headers();
        const locals: Record<string, unknown> = {};
        const r = await loadBballAllTime({ locals, params: { category }, url: new URL(`https://gameonpaper.com/${league}/all-time/players/${category}`), cache: { set }, response: { headers } } as any, league);
        return { r, set, headers, locals, ALL_TIME_CACHE };
    };

    test("a board caches as football's all-time boards do; a failed read is never cached (no-store)", async () => {
        let x = await load('nba', 'pts');
        expect(x.set).toHaveBeenCalledWith(x.ALL_TIME_CACHE);
        expect(x.headers.get('Cache-Control')).toBeNull();
        expect(x.locals.league).toBe('nba');
        st.fail = new SDVRequestError(503, 'nba/player_career_box', 'not loaded yet');
        x = await load('nba', 'pts');
        expect(x.set).toHaveBeenCalledWith(false);
        expect(x.headers.get('Cache-Control')).toBe('no-store');
        expect(x.r).toMatchObject({ category: 'pts', rows: null });
        // a table loaded before its rows: an empty board, not kept either
        st.fail = null; st.rows = [];
        x = await load('nba', 'pts');
        expect(x.set).toHaveBeenCalledWith(false);
        expect(x.headers.get('Cache-Control')).toBe('no-store');
    });

    test('a category outside the whitelist is the 404, and nothing is read (the URL never reaches the API\'s order=)', async () => {
        for (const c of ['passing', 'athlete_id', 'pts;drop', '__proto__', 'constructor', '']) {
            const x = await load('wbb', c);
            expect(x.r, c).toEqual({ notFound: true });
        }
        expect(st.calls).toHaveLength(0);
    });
});

describe('the gates', () => {
    test("the four leagues' /all-time namespace and nothing else", () => {
        for (const lg of ['nba', 'wnba', 'mbb', 'wbb']) {
            expect(bballAllTimeLeague(`/${lg}/all-time/players/pts`)).toBe(lg);
            expect(bballAllTimeLeague(`/${lg}/all-time`)).toBe(lg);
        }
        for (const p of ['/all-time/players/passing', '/nfl/all-time/players/rushing', '/nba/players', '/nba/all-timer', '/cfb/all-time/players/pts']) {
            expect(bballAllTimeLeague(p), p).toBeNull();
        }
    });

    test("ships as 'preview', with an evidence card on each league's board", () => {
        expect(FLAGS['bball-all-time']).toBe('preview');
        expect(FLAG_EVIDENCE['bball-all-time'].reads).toEqual(['nba/player_career_box', 'wnba/player_career_box', 'mbb/player_career_box', 'wbb/player_career_box']);
    });

    test("a Plus page as football's: gated with its flag and its league on, teased like football's all-time boards", () => {
        const preview = { preview: true };
        for (const lg of ['nba', 'wnba', 'mbb', 'wbb']) {
            const p = `/${lg}/all-time/players/pts`;
            expect(isPlusGatedPage(p, preview), p).toBe(true);
            // flag off, or the league off: the route is the site's 404 for everyone, never a sale
            expect(isPlusGatedPage(p, { preview: true, flagOverrides: { 'bball-all-time': false } }), p).toBe(false);
            expect(isPlusGatedPage(p, { preview: true, flagOverrides: { [lg]: false } }), p).toBe(false);
            expect(isPlusGatedPage(p, {}), p).toBe(false);
            expect(plusTeaserPage(p, preview), p).toBe(plusTeaserPage('/all-time/players/passing', preview));
            expect(plusTeaserPage(p, preview), p).toBe(true);
        }
        // a path in the namespace that is no board is the page's 404 for everyone, never a sale or a teaser
        for (const p of ['/nba/all-time', '/nba/all-time/players', '/nba/all-time/players/bogus', '/wbb/all-time/players/pts/x', '/mbb/all-time/players/__proto__']) {
            expect(isPlusGatedPage(p, preview), p).toBe(false);
            expect(plusTeaserPage(p, preview), p).toBe(false);
        }
        // Season Search stays a redirect (its content is the query), as football's
        expect(plusTeaserPage('/nba/search/seasons', { preview: true })).toBe(false);
    });
});

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const PAGES: Record<string, string> = {
        nba: '../src/pages/nba/all-time/players/[category].astro', wnba: '../src/pages/wnba/all-time/players/[category].astro',
        mbb: '../src/pages/mbb/all-time/players/[category].astro', wbb: '../src/pages/wbb/all-time/players/[category].astro',
    };
    async function render(lg: string, category: string, locals: Record<string, unknown> = {}) {
        const { default: Page } = await import(/* @vite-ignore */ PAGES[lg]);
        return container.renderToString(Page, { params: { category }, request: new Request(`https://gameonpaper.com/${lg}/all-time/players/${category}`), locals: { preview: true, league: lg, ...locals } as any });
    }
    const bodyRows = (html: string) => html.split('<tr').filter((r) => r.includes('<td'));

    test('nba points: the careers in order with shared ranks for a tie, names, seasons, the last team\'s logo and the totals', async () => {
        const html = await render('nba', 'pts');
        expect(html).toContain('data-flag="bball-all-time"');
        expect(html).toContain('All-Time Points Leaders');
        const rows = bodyRows(html);
        expect(rows).toHaveLength(NBA.length);
        expect(rows[0]).toContain('LeBron James');
        expect(rows[0]).toContain('2003-04 to 2025-26');
        expect(rows[0]).toContain('https://a.espncdn.com/i/teamlogos/nba/500/13.png');
        expect(rows[0]).toContain('<span>LAL</span>');
        expect(rows[0]).toMatch(/data-stat="pts"[^>]*>40000</);
        // Curry and Bryant share 25,000: both T-3, then 5
        expect(rows.map((r) => /<td class="text-right numeral"[^>]*>([^<]+)</.exec(r)![1])).toEqual(['1', '2', 'T-3', 'T-3', '5', '6', '7', '8']);
        expect(rows[3]).toContain('2001-02 to 2015-16');
        // no name line: the ESPN id; no team: a dash
        expect(rows[7]).toContain('ESPN athlete 4');
        // the scope note names the exhibitions ESPN files as regular season
        expect(html).toContain('All-Star and Rising Stars games');
        expect(html).toMatch(/<option value="\/nba\/all-time\/players\/pts" selected/);
        expect(html.match(/<option /g)).toHaveLength(Object.keys(BBALL_ALL_TIME_CATEGORIES).length);
        expect(html).not.toContain('id="plus-teaser"');
        expect(html).not.toContain('all-time-min-minutes');
    }, 60_000);

    test('a rate board states the 500-minute bar and shows the per-game columns to one decimal (numbers sent as strings too)', async () => {
        st.rows = [career(1, 'A', { pts_pg: 30.123 }), career(2, 'B', { pts_pg: '22.04' })];
        const html = await render('wbb', 'pts_pg');
        expect(html).toContain('id="all-time-min-minutes">500 minutes<');
        expect(html).toContain('Pts/G');
        expect(bodyRows(html)[0]).toMatch(/data-stat="pts_pg"[^>]*>30\.1</);
        expect(bodyRows(html)[1]).toMatch(/data-stat="pts_pg"[^>]*>22\.0</);
        expect(html).toContain('2013-14 on.');
        expect(html).toContain('https://a.espncdn.com/i/teamlogos/ncaa/500/13.png');
    }, 60_000);

    test("'plus-teasers' (locals.plusTeaser, set by the middleware's Plus gate): the first rows, the Plus card and paywall JSON-LD", async () => {
        const html = await render('nba', 'pts', { plusTeaser: true });
        expect(bodyRows(html)).toHaveLength(PLUS_TEASER_ROWS);
        expect(html).toContain('id="plus-teaser"');
        expect(html).toContain('the rest of the top 100');
        expect(html).toContain('"isAccessibleForFree":false');
        // a board no longer than the teaser is shown whole, with no card
        st.rows = NBA.slice(0, PLUS_TEASER_ROWS);
        const short = await render('nba', 'pts', { plusTeaser: true });
        expect(bodyRows(short)).toHaveLength(PLUS_TEASER_ROWS);
        expect(short).not.toContain('id="plus-teaser"');
    }, 60_000);

    test('a failed read (the 503 before the table loads) says the board is unavailable', async () => {
        st.fail = new SDVRequestError(503, 'mbb/player_career_box', 'not loaded yet');
        const html = await render('mbb', 'reb');
        expect(html).toContain('id="all-time-unavailable"');
        expect(bodyRows(html)).toHaveLength(0);
    }, 60_000);

    test('wnba: each career\'s last team as it was that season, era logos and their own dark rules', async () => {
        st.rows = [
            career(1, 'Comets Career', { team_id: 4, first_season: 2003, last_season: 2008 }),     // Houston Comets, folded after 2008
            career(2, 'Shock Career', { team_id: 3, first_season: 2003, last_season: 2008 }),      // Detroit Shock
            career(3, 'Wings Career', { team_id: 3, first_season: 2016, last_season: 2024 }),      // Dallas Wings, the same ESPN id
        ];
        const html = await render('wnba', 'pts');
        const rows = bodyRows(html);
        expect(rows[0]).toContain('<span>HOU</span>');
        expect(rows[0]).not.toContain('teamlogos/wnba/500/4.png');
        expect(rows[1]).toContain('<span>DET</span>');
        expect(rows[2]).toContain('<span>DAL</span>');
        expect(rows[0]).toContain('2003 to 2008');   // the WNBA labels a season by its year
        const keyOf = (row: string) => /team-logo-wnba-(\w+)/.exec(row)![1];
        expect(keyOf(rows[1])).not.toBe(keyOf(rows[2]));
        const darkRules = [...html.matchAll(/img\.(team-logo-wnba-\w+)\{content:url\('([^']+)'\)\}/g)].map((m) => m[1]);
        expect(new Set(darkRules).size).toBe(darkRules.length);
        expect(darkRules).toContain(`team-logo-wnba-${keyOf(rows[2])}`);
        // never DarkModeLogos' one rule per id for every era
        expect(html).not.toMatch(/img\.team-logo-3\s*\{/);
        expect(html).toContain('the All-Star Game as regular season');
    }, 60_000);
});
