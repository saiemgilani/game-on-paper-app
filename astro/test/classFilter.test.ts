// ACC-2026-0118 stat leaders by class, behind 'leaderboard-class-filter': ?class=fr|so|jr|sr on the MBB / WBB player
// boards and the CFB season player boards. On real rows from the Data API (fixtures/README.md, class-filter-boards):
// the class map against ESPN's own labels, the id keys across text and number ids, the roster read's queries, the
// boards' kept rows, the caption and select, and the flag off (the parameter unread, the page unchanged).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// no network: an unmocked Data API read fails the file
const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

type Row = Record<string, any>;
const FX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/class-filter-boards.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;

/** Each read the Data API answers here, by schema, table and season. */
const TABLES: Record<string, Row[]> = {
    'mbb:rosters:2027': FX.mbbRosters2027, 'mbb:rosters:2026': FX.mbbRosters2026, 'mbb:shot_quality_season:2027': FX.mbbPoe2027,
    'mbb:ncaa_rapm:2026': FX.mbbImpact2026, 'mbb:ncaa_player_crosswalk:2026': FX.mbbCrosswalk2026, 'cfb:rosters:2026': FX.cfbRosters2026,
};
const reads: Array<{ table: string; query: Record<string, string> }> = [];
/** As the Data API does: equality on every column filter (`experience_years=1` matches text '1' and double 1.0; `level=player`), `__gte`, and `limit`. */
const eq = (x: unknown, v: string) => x != null && (String(x) === v || (v.trim() !== '' && Number(x) === Number(v)));
function serve(schema: string, table: string, query: Record<string, string>): Row[] {
    reads.push({ table, query });
    const rows = TABLES[`${schema}:${table}:${query.season}`];
    if (!rows) throw new Error(`no capture for ${schema}:${table}:${query.season}`);
    const filters = Object.entries(query).filter(([k]) => !['season', 'select', 'order', 'limit', 'estimand'].includes(k));
    const kept = rows.filter((r) => filters.every(([k, v]) => (k.endsWith('__gte') ? Number(r[k.slice(0, -5)]) >= Number(v) : eq(r[k], v))));
    return kept.slice(0, Number(query.limit ?? 1000));
}
const sdv = vi.hoisted(() => ({ from: vi.fn(), summaries: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // 'leaderboards-v2' (on for a preview viewer) reads the season's league averages: none here, no network
    retrieveLeagueAverages: async () => [],
    retrieveRows: (lg: string, table: string, query: Record<string, string>) => sdv.from({ schema: lg }, table, query),
    retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a),
    retrievePlayerSummaries: (...a: unknown[]) => sdv.summaries(...a),
    retrieveSeasonConferences: async () => [],
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    // the POE board's names: the real roster names under the same ESPN ids
    retrieveSeasonPlayerRows: async () => FX.mbbRosters2027.map((r) => ({ person_id: Number(r.athlete_id), player_name: r.full_name })),
}));
vi.mock('../src/resources/weeklyLeaders', async (orig) => ({ ...(await orig<typeof import('../src/resources/weeklyLeaders')>()), retrieveWeeks: async () => [] }));

import { CLASS_LABEL, CLASS_NOUN, CLASS_YEARS, CLASSES, idKey, idSet, parseClass } from '../src/utils/classFilter';
import { retrieveClassIds } from '../src/resources/playerClass';
import { prepareLeaderboards } from '../src/routes/basketball/leaderboards';
import { BOARD_CAP, CLASS_CAP } from '../src/resources/leaderboards';
import BasketballLeaderboardsRoute from '../src/components/routes/BasketballLeaderboardsRoute.astro';
import { FLAGS } from '../src/utils/features';
import { CACHE_KEY_PARAMS } from '../src/utils/cacheKey';

beforeEach(() => {
    reads.length = 0;
    sdv.from.mockReset(); sdv.summaries.mockReset();
    sdv.from.mockImplementation(async (src: { schema: string }, table: string, query: Record<string, string>) => serve(src.schema, table, query));
    // the CFB summaries read: the captured 2026 passers, ordered by the board's sort (nulls last) and cut at the limit
    sdv.summaries.mockImplementation(async (season: number, _c: string, _t: unknown, sortBy: string, ascending: boolean, limit: number) => {
        reads.push({ table: 'passing', query: { season: String(season), limit: String(limit) } });
        const n = (p: Row) => (p[sortBy] == null ? null : Number(p[sortBy]));
        return FX.cfbPassing2026.toSorted((a, b) => {
            const x = n(a), y = n(b);
            if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
            return ascending ? x - y : y - x;
        }).slice(0, limit);
    });
});

const SADLER = '5210795', CROWE = '5142715';
const ON = { 'bball-leaderboards-v2': true, 'bball-war-boards': true, 'leaderboard-class-filter': true };
const OFF = { ...ON, 'leaderboard-class-filter': false };

describe('the class map and the id keys, on real roster rows', () => {
    test("experience_years 1-4 is ESPN's own Freshman..Senior and FR..SR, in basketball (text) and CFB (double)", () => {
        const rows = [...FX.mbbRosters2027, ...FX.mbbRosters2026, ...FX.cfbRosters2026].filter((r) => r.experience_years != null);
        expect(rows.length).toBeGreaterThan(400);
        expect(new Set(FX.mbbRosters2027.map((r) => typeof r.athlete_id))).toEqual(new Set(['string']));
        expect(new Set(FX.mbbRosters2027.filter((r) => r.experience_years != null).map((r) => typeof r.experience_years))).toEqual(new Set(['string']));
        expect(new Set(FX.cfbRosters2026.map((r) => typeof r.experience_years))).toEqual(new Set(['number']));
        for (const r of rows) {
            const cls = CLASSES.find((c) => CLASS_YEARS[c] === Number(r.experience_years))!;
            expect(cls, JSON.stringify(r)).toBeDefined();
            expect(r.experience_display_value.toLowerCase()).toBe(CLASS_NOUN[cls]);
            if ('experience_abbreviation' in r) expect(r.experience_abbreviation.toLowerCase()).toBe(cls);
        }
    });

    test('ids join as integer keys: the roster text id and the POE board number id are one key; a non-integer has none', () => {
        const poe = FX.mbbPoe2027.find((r) => r.person_id === Number(SADLER))!;
        expect(typeof poe.person_id).toBe('number');
        expect(idKey(poe.person_id)).toBe(idKey(FX.mbbRosters2027.find((r) => r.full_name === 'Miles Sadler')!.athlete_id));
        expect([idKey('5210795'), idKey(5210795), idKey(null), idKey(''), idKey(5210795.5)]).toEqual([SADLER, SADLER, null, null, null]);
        // a float-cast or otherwise non-digit string is not an id: no cast makes it one
        expect([idKey('5210795.0'), idKey('1e3'), idKey('0x10'), idKey(' 5 '), idKey(true), idKey(-1.5)]).toEqual([null, null, null, null, null, null]);
        expect(idSet([1, '1', null, 'x']).size).toBe(1);
    });

    test('?class takes fr / so / jr / sr in any case, and nothing else', () => {
        expect(['fr', 'SO', 'Jr', 'sr', 'gr', 'r-jr', ''].map((c) => parseClass(new URLSearchParams({ class: c })))).toEqual(['fr', 'so', 'jr', 'sr', undefined, undefined, undefined]);
        expect(parseClass(new URLSearchParams())).toBeUndefined();
        expect(CACHE_KEY_PARAMS.has('class')).toBe(true);
        expect(FLAGS['leaderboard-class-filter']).toBe('on');
    });
});

describe('the roster read', () => {
    test("ESPN ids: one rosters read with the class's experience_years", async () => {
        const ids = await retrieveClassIds('mbb', 2027, 'fr');
        expect(reads).toEqual([{ table: 'rosters', query: { season: '2027', experience_years: '1', select: 'athlete_id', limit: '50000' } }]);
        expect(ids.has(SADLER) && ids.has(CROWE)).toBe(true);
        expect([...ids].sort()).toEqual(FX.mbbRosters2027.filter((r) => r.experience_years === '1').map((r) => r.athlete_id).sort());
    });

    test('stats.ncaa.org ids for the Impact board: the same players through the season crosswalk', async () => {
        const ids = await retrieveClassIds('mbb', 2026, 'fr', true);
        expect(reads.map((r) => r.table)).toEqual(['rosters', 'ncaa_player_crosswalk']);
        expect(reads[1].query).toEqual({ season: '2026', select: 'ncaa_player_id,espn_athlete_id', limit: '50000' });
        const names = FX.mbbImpact2026.filter((r) => ids.has(r.player_id)).map((r) => r.player).sort();
        expect(names).toEqual(['AMIR.JENKINS', 'DJ.THOMAS', 'NICHOLAS.RANDALL', 'TRENT.BURNS']);
    });
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const fakeAstro = (query: string, flags: Record<string, boolean>) => ({
    params: {}, url: new URL(`https://gameonpaper.com/mbb/leaderboards${query}`),
    locals: { preview: true, flagOverrides: flags }, cache: { set: vi.fn() }, response: { headers: new Headers() },
}) as any;
async function board(query: string, flags = ON) {
    const data = await prepareLeaderboards(fakeAstro(query, flags), 'mbb');
    const html = await container.renderToString(BasketballLeaderboardsRoute, { props: { data }, locals: { league: 'mbb', preview: true } as App.Locals });
    return { data, html };
}
const playerCells = (html: string) => [...html.matchAll(/<tr[^>]*>\s*<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);

describe('MBB / WBB boards', () => {
    test('2027 Points over expected, freshmen, all players: Miles Sadler (WVU) and Jason Crowe Jr. (MIZ), and every row a freshman', async () => {
        const { data, html } = await board('?season=2027&board=poe&qualified=all&class=fr');
        const shown = data.rows!.map((r) => String(r.person_id));
        expect(shown).toEqual(expect.arrayContaining([SADLER, CROWE]));
        const fr = new Set(FX.mbbRosters2027.filter((r) => r.experience_years === '1').map((r) => r.athlete_id));
        expect(shown.every((id) => fr.has(id))).toBe(true);
        expect(shown.length).toBe(3); // Sadler, Crowe and Toni Bryant; the six upperclassmen are kept off
        expect(playerCells(html).join(' | ')).toMatch(/Miles Sadler[\s\S]*Jason Crowe Jr\.|Jason Crowe Jr\.[\s\S]*Miles Sadler/);
        // the class board reads the whole pool over the floor, not the most-used 500
        expect(reads.find((r) => r.table === 'shot_quality_season')!.query.limit).toBe(String(CLASS_CAP));
        expect(html).toContain('id="lb-class-note"');
        expect(html).toMatch(/<option value="[^"]*class=fr[^"]*" selected>Freshmen<\/option>/);
    });

    test('2026 Impact, freshmen: matched through the crosswalk; the qualified view keeps the two over 600 possessions', async () => {
        const all = await board('?season=2026&qualified=all&class=fr');
        expect(all.data.rows!.map((r) => r.player).sort()).toEqual(['AMIR.JENKINS', 'DJ.THOMAS', 'NICHOLAS.RANDALL', 'TRENT.BURNS']);
        const q = await board('?season=2026&class=fr');
        expect(q.data.rows!.map((r) => r.player).sort()).toEqual(['AMIR.JENKINS', 'DJ.THOMAS']);
        expect(q.data.pool).toHaveLength(FX.mbbImpact2026.length); // rank ties are read before the filters
        expect(q.data.read).toBe(FX.mbbImpact2026.length); // the "no rows yet" count is the read, before the class filter
    });

    test('a switch to another player board keeps the class; Teams and Lineups drop it and offer no class select', async () => {
        const { html } = await board('?season=2027&board=poe&qualified=all&class=fr');
        const boardOpts = html.match(/<select id="lb-board"[\s\S]*?<\/select>/)![0];
        expect(boardOpts).toContain('value="/mbb/leaderboards?class=fr"'); // Impact, the default board
        expect(boardOpts).toContain('value="/mbb/leaderboards?class=fr&amp;board=value"');
        expect(boardOpts).toContain('value="/mbb/leaderboards?board=teams"');
        expect(boardOpts).toContain('value="/mbb/leaderboards?board=lineups"');
        const teams = await board('?season=2027&board=teams&class=fr');
        expect(teams.html).not.toContain('lb-class');
        expect(teams.data).not.toHaveProperty('playerClass');
    });

    test('the class board reads past the most-used 500: a freshman behind 600 busier players is still listed', async () => {
        // 600 real upperclassman POE rows re-keyed ahead of the capture: a BOARD_CAP read would end before any freshman
        const ahead = Array.from({ length: 600 }, (_, i) => ({ ...FX.mbbPoe2027[1], person_id: 9_000_000 + i }));
        TABLES['mbb:shot_quality_season:2027'] = [...ahead, ...FX.mbbPoe2027];
        try {
            const { data } = await board('?season=2027&board=poe&qualified=all&class=fr');
            expect(data.rows!.map((r) => String(r.person_id))).toEqual(expect.arrayContaining([SADLER, CROWE]));
            expect(data.capped).toBe(false);
        } finally {
            TABLES['mbb:shot_quality_season:2027'] = FX.mbbPoe2027;
        }
    });

    test('a season with no class listing (an empty crosswalk read) says so, not "no freshman qualifies"', async () => {
        const saved = TABLES['mbb:ncaa_player_crosswalk:2026'];
        TABLES['mbb:ncaa_player_crosswalk:2026'] = [];
        try {
            const { data, html } = await board('?season=2026&qualified=all&class=fr');
            expect(data.rows).toEqual([]);
            expect(data.classMissing).toBe(true);
            expect(html).toMatch(/There is no class listing for [^<]+ yet, so this board cannot be filtered by class\. <a href="\/mbb\/leaderboards\?season=2026&amp;qualified=all">Show every class<\/a>\./);
            expect(html).not.toContain('meets its filters');
        } finally {
            TABLES['mbb:ncaa_player_crosswalk:2026'] = saved;
        }
    });

    test('an empty class says so and links every class back (never "Choose All", which keeps the class)', async () => {
        // no 2027 freshman has reached the 125-FGA qualifier yet (Sadler 115, Crowe 116)
        const { data, html } = await board('?season=2027&board=poe&class=fr');
        expect(data.rows).toEqual([]);
        expect(html).toContain('No freshman on this board meets its filters yet. <a href="/mbb/leaderboards?board=poe">Show every class</a>.');
        expect(html).not.toContain('Choose "All"');
    });

    test('flag off: ?class is not read and the page is the unfiltered one, byte for byte; no select, no caption', async () => {
        const plain = await board('?season=2027&board=poe&qualified=all', OFF);
        const asked = await board('?season=2027&board=poe&qualified=all&class=fr', OFF);
        expect(asked.html).toBe(plain.html);
        expect(plain.html).not.toContain('lb-class');
        expect(reads.filter((r) => r.table === 'rosters')).toEqual([]);
        expect(reads.filter((r) => r.table === 'shot_quality_season').every((r) => r.query.limit === String(BOARD_CAP))).toBe(true);
        expect(plain.data).not.toHaveProperty('classOffered');
    });
});

/** The whole CFB page (routes/leaderboards.ts prepareClassRead runs in its frontmatter), with its response headers. */
async function cfb(query: string, flags: Record<string, boolean>, metric = 'EPAplay', year = '2026') {
    const { default: Page } = await import('../src/pages/year/[year]/players/[category].astro');
    const res = await container.renderToResponse(Page, {
        params: { year, category: 'passing' },
        request: new Request(`https://gameonpaper.com/year/${year}/players/passing${query || `?sort=${metric}`}`),
        locals: { league: 'cfb', preview: true, flagOverrides: flags } as any, // the container needs only these; Locals' cfContext is a Workers runtime field
    });
    return { html: await res.text(), noStore: res.headers.get('Cache-Control') === 'no-store' };
}
const passers = (html: string) => [...html.matchAll(/<strong>([^<]+)<\/strong><\/a><\/td>/g)].map((m) => m[1]).sort();
const ON_CFB = { 'leaderboard-class-filter': true };

describe('CFB season player boards', () => {
    test('2026 passing, freshmen: only the freshmen (Luke Fahey, Jared Curtis), read from the whole pool', async () => {
        const { html, noStore } = await cfb('?sort=EPAplay&class=fr', ON_CFB);
        expect(passers(html)).toEqual(['Jared Curtis', 'Luke Fahey']);
        expect(noStore).toBe(false);
        expect(reads.find((r) => r.table === 'passing')!.query.limit).toBe('5000');
        expect(html).toContain('id="lb-class-note"');
        expect(html).toContain('FBS Rk');
        expect(html).toMatch(/<option value="\/year\/2026\/players\/passing\?sort=EPAplay&amp;class=fr" selected>Freshmen<\/option>/);
        // the Svelte dropdowns keep the class across a season, category or metric change
        expect(html).toContain('&amp;class=fr');
    });

    test('the class board is the whole pool, not the national top 150 cut down', async () => {
        // 200 real upperclassman rows re-keyed ahead of every freshman: a top-150 read would hold no freshman at all
        const ahead = Array.from({ length: 200 }, (_, i) => ({ ...FX.cfbPassing2026[0], player_id: 9_000_000 + i, EPAplay_rank: 1 }));
        const base = sdv.summaries.getMockImplementation()!;
        sdv.summaries.mockImplementation(async (...a: any[]) => [...ahead, ...(await base(...a))].slice(0, a[5]));
        const { html } = await cfb('?sort=EPAplay&class=fr', ON_CFB);
        expect(passers(html)).toEqual(['Jared Curtis', 'Luke Fahey']);
    });

    test('2026 dropbacks (a counting board, unranked rows shown), seniors: exactly the captured seniors', async () => {
        const { html } = await cfb('?sort=dropbacks&class=sr', ON_CFB, 'dropbacks');
        const sr = new Set(FX.cfbRosters2026.filter((r) => r.experience_abbreviation === 'SR').map((r) => Number(r.athlete_id)));
        const want = FX.cfbPassing2026.filter((p) => sr.has(Number(p.player_id)) && p.dropbacks != null).map((p) => p.passer_player_name).sort();
        expect(want.length).toBeGreaterThan(3);
        expect(want).toContain('Dante Moore');
        expect(passers(html)).toEqual(want);
    });

    test('a failed roster read says the class lists are unavailable, never "no qualifying players", and is not cached', async () => {
        sdv.from.mockImplementation(async (_src: unknown, table: string) => { throw new Error(`${table} is down`); });
        const { html, noStore } = await cfb('?sort=EPAplay&class=fr', ON_CFB);
        expect(html).toContain('Please try again shortly. <a href="/year/2026/players/passing?sort=EPAplay">Show every class</a>.');
        expect(html).toContain('<a href="/year/2026/players/passing?sort=EPAplay">Show every class</a>');
        expect(html).not.toContain('No qualifying players');
        expect(passers(html)).toEqual([]);
        expect(noStore).toBe(true);
    });

    test('a season with no class listing (an empty roster read) says so and is not cached', async () => {
        sdv.from.mockImplementation(async () => []);
        const { html, noStore } = await cfb('?sort=EPAplay&class=fr', ON_CFB);
        expect(html).toContain('There is no class listing for 2026 yet, so this board cannot be filtered by class. <a href="/year/2026/players/passing?sort=EPAplay">Show every class</a>.');
        expect(html).not.toContain('No qualifying players');
        expect(noStore).toBe(true);
    });

    // ACC-2026-0620: 2004 to 2024 rosters hold a player's last-known class, so those boards offer none
    test.each([['2024', false], ['2025', true]] as const)('%s: class select offered is %s', async (year, offered) => {
        const { html } = await cfb('?sort=EPAplay', ON_CFB, 'EPAplay', year);
        expect(html.includes('id="lb-class"')).toBe(offered);
        expect(passers(html).length).toBeGreaterThan(3);
    });

    test('a class asked for before 2025 (a kept link, or the season select) says why, reads no roster and is cached', async () => {
        const { html, noStore } = await cfb('?sort=EPAplay&class=sr', ON_CFB, 'EPAplay', '2019');
        expect(html).toContain("Players&#39; classes are listed from 2025 on, so the 2019 board cannot be filtered by class. ");
        expect(html).toContain('<a href="/year/2019/players/passing?sort=EPAplay">Show every class</a>');
        expect(html).not.toContain('id="lb-class-note"');
        expect(html).not.toContain('No qualifying players');
        expect(passers(html)).toEqual([]);
        expect(reads.filter((r) => r.table === 'rosters')).toEqual([]);
        expect(noStore).toBe(false);
    });

    test('flag off: ?class is not read and the board is the unfiltered one, byte for byte', async () => {
        const plain = await cfb('?sort=EPAplay', { 'leaderboard-class-filter': false });
        const asked = await cfb('?sort=EPAplay&class=fr', { 'leaderboard-class-filter': false });
        expect(asked.html).toBe(plain.html);
        expect(plain.html).not.toContain('lb-class');
        expect(reads.filter((r) => r.table === 'rosters')).toEqual([]);
    });
});

test('labels', () => {
    expect(CLASSES.map((c) => CLASS_LABEL[c])).toEqual(['Freshmen', 'Sophomores', 'Juniors', 'Seniors']);
});
