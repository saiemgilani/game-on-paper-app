// NM-0374 (owner 2026-12-11: "BPM free, rest Plus"): once 'gop-plus' launches, the basketball Impact board shows a viewer
// without Plus the sample and BPM alone, with a line to GoP Plus; RAPM, SPM, BOBAN and WAR are Plus. The NBA's Season vs
// Current view and the college impact board (RAPM alone) are Plus pages (utils/plus.ts isBasketballPlusPage): a bare
// college URL is the teams board without Plus. The board picker lists the Plus boards to every viewer, marked " (Plus)" as
// the Header's menu is. Before the launch nothing changes for anyone. Free, Plus and Pro viewers, launched and not, on
// real producer output (fixtures/README.md: leaderboards-v2-2026.json.gz).
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

type Row = Record<string, any>;
const FX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/leaderboards-v2-2026.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;
const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: (...a: unknown[]) => sdv.rows(...a),
    retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a),
}));
const shots = vi.hoisted(() => ({ players: vi.fn() }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => shots.players(...a) }));

import { prepareLeaderboards } from '../src/routes/basketball/leaderboards';
import BasketballLeaderboardsRoute from '../src/components/routes/BasketballLeaderboardsRoute.astro';
import { isPlusGatedPage } from '../src/utils/plus';
import { skipsCache } from '../src/utils/cacheKey';
import { FLAGS } from '../src/utils/features';
import { boardSpec, parseControls } from '../src/utils/leaderboards';
import type { BasketballLeague } from '../src/utils/league';

function serve(league: string, table: string, q: Record<string, string>): Row[] {
    const t: Record<string, Row[]> = {
        'nba:player_impact': FX.nbaImpact, 'mbb:ncaa_rapm': q.select === 'player_id,player' ? FX.mbbNames : FX.mbbImpact,
        'mbb:team_season_rates': FX.mbbRates,
    };
    const rows = t[`${league}:${table}`];
    if (!rows) throw new Error(`no capture for ${league}:${table}`);
    return rows;
}
beforeEach(() => {
    sdv.rows.mockReset(); sdv.from.mockReset(); shots.players.mockReset();
    sdv.rows.mockImplementation(async (lg: string, table: string, q: Record<string, string>) => serve(lg, table, q));
    sdv.from.mockImplementation(async (src: { schema: string }, table: string, q: Record<string, string>) => serve(src.schema.replace('_stats', ''), table, q));
    shots.players.mockImplementation(async () => FX.nbaNames);
});

const VIEWERS = {
    free: {},
    plus: { plus: { tier: 'plus', expires: '2099-01-01T00:00:00Z', email: 'p@example.com' } },
    pro: { plus: { tier: 'pro', expires: '2099-01-01T00:00:00Z', email: 'q@example.com' }, pro: { tier: 'pro', expires: '2099-01-01T00:00:00Z' } },
    // a signed-in admin (middleware.ts sets adminPlus), and the same admin on ?admin_view=live
    admin: { adminAuthed: true, adminPlus: true },
    adminLive: { adminAuthed: true, adminPlus: false },
} as const;
type Viewer = keyof typeof VIEWERS;
const localsFor = (who: Viewer, launched: boolean) => ({
    preview: true, flagOverrides: { 'bball-leaderboards-v2': true, 'bball-war-boards': true, 'gop-plus': launched }, ...VIEWERS[who],
});
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function board(lg: BasketballLeague, query: string, who: Viewer, launched: boolean) {
    const locals = localsFor(who, launched);
    const A = { params: {}, url: new URL(`https://gameonpaper.com/${lg}/leaderboards${query}`), locals: { ...locals }, cache: { set: vi.fn() }, response: { headers: new Headers() } } as any;
    const data = await prepareLeaderboards(A, lg);
    const html = await container.renderToString(BasketballLeaderboardsRoute, { props: { data }, locals: { league: lg, ...locals } as unknown as App.Locals });
    return { data, html };
}
const selectOptions = (html: string, id: string) => [...(html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))?.[0] ?? '').matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => ({ href: m[1].replace(/&amp;/g, '&'), label: m[2] }));
const keys = (data: Awaited<ReturnType<typeof board>>['data']) => data.spec.cols.map((c) => c.key);
const BPM_ONLY = ['gp', 'min', 'off_poss', 'def_poss', 'obpm', 'dbpm', 'bpm'];
const ALL_PRO = ['gp', 'min', 'off_poss', 'def_poss', 'o_rapm', 'd_rapm', 'rapm', 'adj_rapm', 'ospm', 'dspm', 'spm', 'obpm', 'dbpm', 'bpm', 'boban', 'war'];

describe("before the launch ('gop-plus' not launched) nothing changes for anyone", () => {
    test.each(['nba', 'mbb'] as const)('%s: free, Plus and Pro viewers get the same page, every impact measure', async (lg) => {
        const [free, plus, pro] = await Promise.all((['free', 'plus', 'pro'] as const).map((w) => board(lg, '', w, false)));
        expect(free.html).toBe(plus.html);
        expect(free.html).toBe(pro.html);
        expect(free.data.controls.board).toBe('impact');
        expect(free.data.bpmOnly).toBeUndefined();
        expect(free.html).not.toContain('(Plus)');
        expect(free.html).not.toContain('lb-plus-note');
        if (lg === 'nba') expect(keys(free.data)).toEqual(ALL_PRO);
    });
});

describe("launched: the pros' impact board", () => {
    test('a viewer without Plus: the sample and BPM alone, sorted by BPM, with the line to GoP Plus', async () => {
        const { data, html } = await board('nba', '', 'free', true);
        expect(data.bpmOnly).toBe(true);
        expect(keys(data)).toEqual(BPM_ONLY);
        expect(data.controls.sort).toBe('bpm');
        // the NBA's copy of /pricing in preview (bball-site-pages, ACC-2026-0390)
        expect(html).toContain('<span id="lb-plus-note"> RAPM, SPM, WAR and the rest of the impact family come with <a href="/nba/pricing#plus" data-plus-return>GoP Plus</a>.</span>');
        expect(html).not.toMatch(/>RAPM<|>SPM<|>BOBAN<|>WAR</);
        expect(html).toContain('>BPM<');
    });
    test('an admin reads it as Plus does; on ?admin_view=live, as a viewer without Plus', async () => {
        expect((await board('nba', '', 'admin', true)).data.bpmOnly).toBeUndefined();
        const admin = await board('nba', '', 'admin', true);
        expect(keys(admin.data)).toEqual(ALL_PRO);
        expect(admin.html).not.toContain('lb-plus-note');
        expect((await board('nba', '', 'adminLive', true)).data.bpmOnly).toBe(true);
    });
    test.each(['plus', 'pro'] as const)('a %s viewer: every measure, no line to Plus', async (who) => {
        const { data, html } = await board('nba', '', who, true);
        expect(data.bpmOnly).toBeUndefined();
        expect(keys(data)).toEqual(ALL_PRO);
        expect(data.controls.sort).toBe('rapm');
        expect(html).not.toContain('lb-plus-note');
    });
    test('Plus and Pro viewers get the same page', async () => {
        expect((await board('nba', '', 'plus', true)).html).toBe((await board('nba', '', 'pro', true)).html);
    });
    test.each(['free', 'plus', 'pro'] as const)('%s: the picker lists the Plus boards marked, as the menu does; the impact board unmarked, named for what it shows', async (who) => {
        const { html } = await board('nba', '', who, true);
        const free = who === 'free';
        const impact = free ? 'Impact (BPM)' : 'Impact (RAPM, SPM, BPM)';
        expect(selectOptions(html, 'lb-board').map((o) => o.label)).toEqual([impact, 'Teams', 'Lineups (Plus)', 'Wins Above Replacement (Plus)', 'Shot Making (Plus)', 'Recent Form']);
        expect(selectOptions(html, 'lb-impact').map((o) => o.label)).toEqual([free ? 'BPM' : 'All measures', 'Season vs Current (Plus)']);
        expect(html).toContain(`<title>NBA leaderboards: ${impact}, `);
    });
    test('a viewer without Plus asking for Season vs Current gets the BPM board (the middleware sends the URL to the Plus card first)', async () => {
        const { data } = await board('nba', '?impact=current', 'free', true);
        expect(data.controls.impact).toBe('measures');
        expect(keys(data)).toEqual(BPM_ONLY);
    });
    test('a viewer without Plus: no sort, basis or view parameter brings back a Plus column', async () => {
        for (const q of ['?sort=rapm', '?sort=war&view=percentiles', '?sort=spm&basis=per75', '?board=impact&sort=boban&impact=current&view=percentiles']) {
            const { data, html } = await board('nba', q, 'free', true);
            expect(keys(data), q).toEqual(BPM_ONLY);
            expect(data.controls.sort, q).toBe('bpm');
            expect(html, q).not.toMatch(/>RAPM<|>SPM<|>BOBAN<|>WAR</);
        }
    });
    test('the WNBA: BPM alone without Plus, and no Season vs Current at all', () => {
        expect(boardSpec('impact', 'wnba', 'ratings', 'measures', true).cols.map((c) => c.key)).toEqual(BPM_ONLY);
        expect(parseControls(new URLSearchParams('impact=current'), 'wnba', () => true, false, undefined, true)).toMatchObject({ board: 'impact', impact: 'measures', sort: 'bpm' });
        expect(boardSpec('impact', 'wnba', 'ratings', 'measures', false).cols.map((c) => c.key)).toEqual(ALL_PRO);
    });
    test('a Plus viewer keeps Season vs Current', async () => {
        const { data } = await board('nba', '?impact=current', 'plus', true);
        expect(data.controls.impact).toBe('current');
    });
});

describe('launched: the college impact board, RAPM alone, is a Plus page', () => {
    test('a viewer without Plus: a bare URL is the teams board; the picker offers Impact marked, leading to ?board=impact', async () => {
        const { data, html } = await board('mbb', '', 'free', true);
        expect(data.controls.board).toBe('teams');
        expect(html).not.toContain('lb-plus-note');
        const impact = selectOptions(html, 'lb-board').find((o) => o.label.startsWith('Impact'))!;
        expect(impact.label).toBe('Impact (RAPM) (Plus)');
        expect(impact.href).toContain('board=impact');
        expect(isPlusGatedPage('/mbb/leaderboards', localsFor('free', true), new URL(`https://x${impact.href}`).searchParams)).toBe(true);
    });
    test('a viewer without Plus who reaches ?board=impact anyway gets the teams board, never RAPM', async () => {
        const { data, html } = await board('mbb', '?board=impact', 'free', true);
        expect(data.controls.board).toBe('teams');
        expect(html).not.toMatch(/>RAPM</);
    });
    test("a viewer without Plus: every link names its board, so a URL is the same board to a viewer with Plus", async () => {
        const { html } = await board('mbb', '?group=factors', 'free', true);
        const hrefs = ['lb-board', 'lb-group', 'lb-season'].flatMap((id) => selectOptions(html, id).map((o) => o.href)).filter((h) => h.includes('/mbb/leaderboards'));
        expect(hrefs.length).toBeGreaterThan(5);
        for (const h of hrefs) expect(h, h).toMatch(/[?&]board=(teams|impact|lineups|value|poe)\b/);
        expect(html).toMatch(/<link rel="canonical" href="[^"]*board=teams/);
        // a Plus viewer's links keep today's shape: the impact board is the bare URL
        const plus = await board('mbb', '', 'plus', true);
        expect(selectOptions(plus.html, 'lb-board').find((o) => o.label.startsWith('Impact'))!.href).not.toContain('board=');
    });
    test('a viewer without Plus with a class filter: the teams board, no class select, no RAPM', async () => {
        const { data, html } = await board('mbb', '?class=fr', 'free', true);
        expect(data.controls.board).toBe('teams');
        expect(data.classOffered).toBeUndefined();
        expect(html).not.toMatch(/>RAPM</);
    });
    test.each(['plus', 'pro'] as const)('a %s viewer: a bare URL is the impact board (RAPM)', async (who) => {
        const { data, html } = await board('mbb', '', who, true);
        expect(data.controls.board).toBe('impact');
        expect(html).toMatch(/>RAPM</);
        expect(selectOptions(html, 'lb-board').find((o) => o.label.startsWith('Impact'))!.label).toBe('Impact (RAPM) (Plus)');
    });
});

describe('launched: the pages the middleware sends to the Plus card', () => {
    const gated = (path: string, q: string) => isPlusGatedPage(path, localsFor('free', true), new URLSearchParams(q));
    test('Season vs Current (NBA) and the college impact board; the free boards are not', () => {
        expect(gated('/nba/leaderboards', 'impact=current')).toBe(true);
        expect(gated('/nba/leaderboards', 'board=impact&impact=current')).toBe(true);
        expect(gated('/mbb/leaderboards', 'board=impact')).toBe(true);
        expect(gated('/wbb/leaderboards', 'board=impact')).toBe(true);
        expect(gated('/nba/leaderboards', '')).toBe(false);
        expect(gated('/nba/leaderboards', 'board=impact')).toBe(false);
        expect(gated('/wnba/leaderboards', 'board=impact')).toBe(false);
        expect(gated('/mbb/leaderboards', '')).toBe(false);
        expect(gated('/mbb/leaderboards', 'board=teams')).toBe(false);
        // the board the route resolves: a missing, empty or unknown ?board= is the impact board
        expect(gated('/nba/leaderboards', 'board=&impact=current')).toBe(true);
        expect(gated('/nba/leaderboards', 'board=IMPACT&impact=current')).toBe(true);
        expect(gated('/nba/leaderboards', 'board=teams&impact=current')).toBe(false);
        expect(gated('/nba/leaderboards', 'board=value&impact=current'), 'the WAR board, itself Plus').toBe(true);
        expect(isPlusGatedPage('/nba/leaderboards', { ...localsFor('free', true), flagOverrides: { 'bball-leaderboards-v2': true, 'bball-war-boards': false, 'gop-plus': true } }, new URLSearchParams('board=value&impact=current')), "war boards off: ?board=value is the impact board").toBe(true);
    });
    test('not launched: none of them', () => {
        for (const [p, q] of [['/nba/leaderboards', 'impact=current'], ['/mbb/leaderboards', 'board=impact']]) {
            expect(isPlusGatedPage(p, localsFor('free', false), new URLSearchParams(q))).toBe(false);
        }
    });
});

describe("launched for everyone ('gop-plus' on): the gated URLs never reach Workers Caching (cacheKey.ts skipsCache)", () => {
    const saved = { ...FLAGS };
    beforeEach(() => { Object.assign(FLAGS, { 'gop-plus': 'on', nba: 'on', mbb: 'on', 'bball-leaderboards-v2': 'on' }); });
    afterAll(() => { Object.assign(FLAGS, saved); });
    const skips = (u: string) => skipsCache(new Request(`https://gameonpaper.com${u}`));
    test('Season vs Current and the college impact board skip it; the free boards keep it', () => {
        expect(skips('/nba/leaderboards?impact=current')).toBe(true);
        expect(skips('/mbb/leaderboards?board=impact')).toBe(true);
        expect(skips('/nba/leaderboards')).toBe(false);
        expect(skips('/mbb/leaderboards')).toBe(false);
    });
});
