// BB-G57 and ACC-2026-0355: /games/find (college football), /nfl/games/find and /<nba|wnba|mbb|wbb>/games/find, behind
// 'game-finder'. Real data only (fixtures/README.md): game-finder-wnba-2025.json.gz, sdv-db's game finder run over the whole
// 2025 WNBA release season, and game-finder-football-coach.json.gz, sdv-db #372's route run over its own warehouse fixtures
// (NFL 2024, CFB 2024 week 1 and postseason, the WNBA 2025 and Memphis 2025 coaches of record). Every total, count and row on
// the page is the route's answer. game-finder-college-coach.json.gz is the same for the college coaches (CFB 2024 week 1 and the
// postseason, Ohio State's men in 2023-24, Utah's women in 2024-25). The Plus gate in front of the page is test/plus.test.ts.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

const gz = (f: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString());
const FIX = gz('game-finder-wnba-2025.json.gz');
const FB = gz('game-finder-football-coach.json.gz');
const CC = gz('game-finder-college-coach.json.gz');
// the WNBA file predates the league field; the other two also hold the page's whole query (its sort and caps), checked exactly
const ALL = [...Object.values(FIX).map((f: any) => ({ league: 'wnba', ...f })), ...[...Object.values(FB), ...Object.values(CC)].map((f: any) => ({ ...f, exact: true }))] as any[];
const calls: [string, string, Record<string, string>][] = [];
const read = vi.hoisted(() => ({ fail: false, bare: false, status: 0, errorBody: '' }));
// the filters a query carries, order-free (the page adds the unit, its sort and the caps)
const strip = ({ order: _o, limit: _l, counts_limit: _c, unit: _u, ...rest }: Record<string, string>) => Object.entries(rest).sort();
vi.mock('../src/resources/sdv', () => ({
    retrieveBodyFrom: async (source: { apiBase: string }, endpoint: string, q: Record<string, string>) => {
        calls.push([source.apiBase, endpoint, q]);
        if (read.fail) throw new Error('503');
        if (read.status) throw Object.assign(new Error(read.errorBody), { status: read.status });
        const hit = ALL.find((f) => source.apiBase.endsWith(`/${f.league}`) && JSON.stringify(strip(f.query)) === JSON.stringify(strip(q)) && f.body.unit === q.unit);
        if (!hit) throw new Error(`no fixture for ${source.apiBase} ${JSON.stringify(q)}`);
        if (hit.exact) expect(q).toEqual(hit.query);
        return read.bare ? { data: hit.body.data } : hit.body;
    },
    retrieveRows: async () => { throw new Error('unexpected read'); },
    retrieveRowsFrom: async () => { throw new Error('unexpected read'); },
}));

import { finderTeams, prepareGameFinder } from '../src/features/gameFinder/route';
import { keyedRequest } from '../src/utils/cacheKey';
import { FLAGS } from '../src/utils/features';
import { FINDER_ROUNDS, finderHref, finderQuery, finderStats, parseFinder } from '../src/features/gameFinder/filters';
import type { League } from '../src/utils/league';
import { bballOnly } from './helpers/flags';

const on = () => ({ preview: true, flagOverrides: bballOnly('game-finder') });
const SEASONS = [2023, 2024, 2025, 2026];
const pathOf = (league: League) => (league === 'cfb' ? '/games/find' : `/${league}/games/find`);
const prep = (query: string, locals: Record<string, unknown> = on(), league: League = 'wnba') => {
    const astro: any = { locals, url: new URL(`https://gameonpaper.com${pathOf(league)}${query}`), params: {}, response: { headers: new Headers() }, cache: { set: vi.fn() } };
    return prepareGameFinder(astro, league);
};
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const PAGES: Record<League, () => Promise<any>> = {
    cfb: () => import('../src/pages/games/find.astro'), nfl: () => import('../src/pages/nfl/games/find.astro'),
    nba: () => import('../src/pages/nba/games/find.astro'), wnba: () => import('../src/pages/wnba/games/find.astro'),
    mbb: () => import('../src/pages/mbb/games/find.astro'), wbb: () => import('../src/pages/wbb/games/find.astro'),
};
const render = async (query: string, locals: Record<string, unknown> = on(), league: League = 'wnba') => {
    const { default: Page } = await PAGES[league]();
    return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${pathOf(league)}${query}`), locals: locals as unknown as App.Locals });
};
const section = (html: string, id: string) => html.split(`id="${id}"`)[1]?.split('</section>')[0] ?? '';
const row = (html: string, gameId: number) => section(html, 'game-finder-games').split(`data-game-id="${gameId}"`)[1].split('</tr>')[0];
const headers = (html: string) => [...section(html, 'game-finder-games').matchAll(/<abbr title="([^"]+)">/g)].map((m) => m[1]);

describe('the URL', () => {
    test('thresholds are whole numbers on the unit, seasons are listed ones, a reversed range is put in order', () => {
        const f = parseFinder(new URLSearchParams('pts=30&reb=x&ast=1.5&min=40&fg3m=05&from=2026&to=2023&type=3&ha=away&res=W&bogus=1'), SEASONS, 2026, 'wnba');
        expect(f).toEqual({ unit: 'player', stats: { pts: 30, fg3m: 5, min: 40 }, from: 2023, to: 2026, type: 3, round: null, homeAway: 'away', result: 'W', team: null, opp: null, sort: null });
        // minutes are not on the team box, and an unknown season is the current one
        expect(parseFinder(new URLSearchParams('unit=team&min=40&pts=100&from=1990'), SEASONS, 2026, 'wnba')).toMatchObject({ unit: 'team', stats: { pts: 100 }, from: 2026, to: 2026 });
    });
    test("the API query: one __gte per threshold, ordered by the first, the route's caps", () => {
        const f = parseFinder(new URLSearchParams('reb=10&pts=20&from=2025&to=2025&type=3'), SEASONS, 2026, 'wnba');
        expect(finderQuery(f)).toEqual({ unit: 'player', season_from: '2025', season_to: '2025', pts__gte: '20', reb__gte: '10', season_type: '3', order: '-pts', limit: '100', counts_limit: '25' });
    });
    test('?sort= (ACC-2026-0508): a stat of the unit, highest or lowest first, alone or over thresholds; anything else is no sort', () => {
        const parse = (q: string, league: League = 'wnba') => parseFinder(new URLSearchParams(q), SEASONS, 2026, league);
        expect(finderQuery(parse('sort=fga'))).toMatchObject({ order: '-fga' });
        expect(finderQuery(parse('min=30&sort=pts-low'))).toMatchObject({ min__gte: '30', order: 'pts' });
        for (const q of ['sort=bogus', 'sort=-pts', 'sort=pts-high', 'sort=', 'unit=team&sort=min']) expect(parse(q).sort, q).toBeNull();
        expect(parse('sort=targets', 'nfl').sort).toEqual({ key: 'targets', low: false });
        expect(parse('sort=targets', 'cfb').sort).toBeNull();
        expect(finderHref('/x', parse('pts=30&sort=fga-low'), 2026)).toBe('/x?pts=30&sort=fga-low');
        expect(new URL(keyedRequest(new Request('https://gameonpaper.com/wnba/games/find?opp_pts=1&sort=fga-low&utm_source=x')).url).search).toBe('?opp_pts=1&sort=fga-low');
        // every basketball key is one the route serves (sdv-db docs/api.md, the game finder's stat keys)
        expect(finderStats('nba', 'player').map(([k]) => k).sort()).toEqual(['pts', 'reb', 'oreb', 'dreb', 'ast', 'stl', 'blk', 'tov', 'pf', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'min', 'opp_pts'].sort());
        expect(finderStats('nba', 'team').map(([k]) => k)).not.toContain('min');
    });
    test('?type=<round> (ACC-2026-0508): one playoff round of the league, in the Games select; another league\'s round or football is no filter', () => {
        const parse = (q: string, league: League) => parseFinder(new URLSearchParams(q), SEASONS, 2026, league);
        const f = parse('pts=30&type=conference_finals', 'nba');
        expect(f).toMatchObject({ type: 3, round: 'conference_finals' });
        expect(finderQuery(f)).toMatchObject({ season_type: '3', round: 'conference_finals' });
        expect(finderHref('/x', f, 2026)).toBe('/x?pts=30&type=conference_finals');
        expect(finderQuery(parse('pts=30&type=3', 'nba'))).not.toHaveProperty('round');
        for (const [q, l] of [['type=conference_finals', 'wnba'], ['type=sweet_16', 'nba'], ['type=finals', 'mbb'], ['type=finals', 'nfl'], ['type=finals', 'cfb']] as const) expect(parse(q, l), `${l} ${q}`).toMatchObject({ type: null, round: null });
        // sdv-db api/game_rounds.py ROUNDS, in its order
        const keys = Object.fromEntries(Object.entries(FINDER_ROUNDS).map(([l, rounds]) => [l, rounds.map(([k]) => k).join()]));
        const college = 'opening_round,round_of_64,round_of_32,sweet_16,elite_8,final_four,championship';
        expect(keys).toEqual({ nba: 'first_round,conference_semifinals,conference_finals,finals', wnba: 'first_round,second_round,semifinals,finals', mbb: college, wbb: college });
    });
    test('every finder parameter is kept in the cache key, so a search never renders the default page', () => {
        const all = 'ast=1&blk=1&fg3m=1&from=2025&ftm=1&ha=home&min=1&pts=1&reb=1&res=W&stl=1&to=2025&tov=1&type=3&unit=team';
        expect(new URL(keyedRequest(new Request(`https://gameonpaper.com/wnba/games/find?${all}&utm_source=x`)).url).search).toBe(`?${all}`);
        const fb = 'from=2024&pass_yds=300&rec_td=2&res=T&to=2024&unit=coach';
        expect(new URL(keyedRequest(new Request(`https://gameonpaper.com/nfl/games/find?${fb}&utm_source=x`)).url).search).toBe(`?${fb}`);
    });
    test('defaults stay off the page URL', () => {
        expect(finderHref('/wnba/games/find', parseFinder(new URLSearchParams('pts=30'), SEASONS, 2026, 'wnba'), 2026)).toBe('/wnba/games/find?pts=30');
        expect(finderHref('/wnba/games/find', parseFinder(new URLSearchParams('unit=team&pts=100&from=2025&to=2025&ha=home&res=W'), SEASONS, 2026, 'wnba'), 2026))
            .toBe('/wnba/games/find?unit=team&pts=100&from=2025&to=2025&ha=home&res=W');
    });
    test("football: the box's keys per unit, the NFL-only columns, and a tie", () => {
        const q = new URLSearchParams('pass_yds=300&targets=10&qb_hits=2&pts=40&res=T');
        expect(parseFinder(q, SEASONS, 2026, 'nfl')).toMatchObject({ unit: 'player', stats: { pass_yds: 300, targets: 10, qb_hits: 2 }, result: 'T' });
        // the CFB box has no targets or QB hits (the route answers 400 to them), and a team game has no targets
        expect(parseFinder(q, SEASONS, 2026, 'cfb')).toMatchObject({ unit: 'player', stats: { pass_yds: 300 }, result: 'T' });
        expect(parseFinder(new URLSearchParams(`unit=team&${q}&plays=70`), SEASONS, 2026, 'nfl').stats).toEqual({ pts: 40, pass_yds: 300, plays: 70 });
        expect(parseFinder(new URLSearchParams('unit=team&plays=70&pts=40'), SEASONS, 2026, 'cfb').stats).toEqual({ pts: 40 });
        // basketball has no ties
        expect(parseFinder(new URLSearchParams('pts=30&res=T'), SEASONS, 2026, 'nba').result).toBeNull();
        // every key the page offers is one sdv-db #372 serves (its docstring's lists), in its order within each category
        expect(finderStats('nfl', 'player').map(([k]) => k).sort()).toEqual(['cmp', 'att', 'pass_yds', 'pass_td', 'int', 'rush_att', 'rush_yds', 'rush_td', 'rec', 'rec_yds', 'rec_td', 'targets',
            'tackles', 'solo', 'sacks', 'tfl', 'pd', 'qb_hits', 'def_td', 'def_int', 'fum_lost', 'fgm', 'fga', 'xpm', 'xpa', 'kick_pts', 'punts', 'punt_yds'].sort());
        expect(finderStats('nfl', 'coach').map(([k]) => k).sort()).toEqual(['pts', 'opp_pts', 'total_yds', 'pass_yds', 'rush_yds', 'rush_att', 'cmp', 'att', 'first_downs', 'tov', 'int', 'fum_lost', 'plays'].sort());
        expect(finderStats('cfb', 'player').some(([k]) => k === 'targets' || k === 'qb_hits')).toBe(false);
    });
    test('the coach unit is in every league; an unknown unit is the player unit', () => {
        for (const l of ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const) {
            expect(parseFinder(new URLSearchParams('unit=coach&pts=40'), SEASONS, 2026, l).unit, l).toBe('coach');
            expect(parseFinder(new URLSearchParams('unit=referee&pts=40'), SEASONS, 2026, l).unit, l).toBe('player');
        }
        // a coach's games are team games: the team keys
        expect(parseFinder(new URLSearchParams('unit=coach&pts=90&min=30'), SEASONS, 2026, 'wnba')).toMatchObject({ unit: 'coach', stats: { pts: 90 } });
    });
    test("team and opponent (BB-G63): ids on the league's team list round-trip as team / opp and reach the route as team_id / opponent_team_id", () => {
        const ids = finderTeams('nba').map((t) => t.id);
        // ESPN's Lakers (13) and Celtics (2): the NBA list is ESPN-keyed, as the route's team_id is
        expect(finderTeams('nba').filter((t) => t.id === 13 || t.id === 2).map((t) => t.name)).toEqual(['Boston Celtics', 'Los Angeles Lakers']);
        const f = parseFinder(new URLSearchParams('pts=40&team=13&opp=2'), SEASONS, 2026, 'nba', ids);
        expect([f.team, f.opp]).toEqual([13, 2]);
        expect(finderHref('/nba/games/find', f, 2026)).toBe('/nba/games/find?pts=40&team=13&opp=2');
        expect(parseFinder(new URL(`https://x${finderHref('/nba/games/find', f, 2026)}`).searchParams, SEASONS, 2026, 'nba', ids)).toEqual(f);
        expect(finderQuery(f)).toMatchObject({ team_id: '13', opponent_team_id: '2' });
        // an id off the list, a non-number or no list at all is any team: nothing reaches the route
        for (const q of ['team=99999&opp=x', 'team=-13&opp=2.0', 'team=13 &opp=']) {
            const g = parseFinder(new URLSearchParams(`pts=40&${q}`), SEASONS, 2026, 'nba', ids);
            expect([g.team, g.opp], q).toEqual([null, null]);
            expect(Object.keys(finderQuery(g)), q).not.toContain('team_id');
            expect(Object.keys(finderQuery(g)), q).not.toContain('opponent_team_id');
        }
        expect(parseFinder(new URLSearchParams('pts=40&team=13'), SEASONS, 2026, 'nba').team).toBeNull();
        // every league has a list, football's from the team index (Kansas City 12, Buffalo 2; Alabama 333)
        for (const l of ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const) expect(finderTeams(l).length, l).toBeGreaterThan(10);
        expect(finderTeams('nfl').find((t) => t.id === 12)?.name).toBe('Kansas City Chiefs');
        expect(finderTeams('cfb').some((t) => t.id === 333)).toBe(true);
        // college basketball offers the programs that left D-I (Savannah State), and no team twice
        expect(finderTeams('mbb').filter((t) => t.id === 2542).length).toBe(1);
        expect(parseFinder(new URLSearchParams('pts=40&team=2542'), SEASONS, 2026, 'mbb', finderTeams('mbb').map((t) => t.id)).team).toBe(2542);
        for (const l of ['mbb', 'wbb'] as const) expect(new Set(finderTeams(l).map((t) => t.id)).size, l).toBe(finderTeams(l).length);
        // the opponent key is kept in the cache key (the team key already was)
        expect(new URL(keyedRequest(new Request('https://gameonpaper.com/nba/games/find?pts=40&team=13&opp=2&utm_source=x')).url).search).toBe('?opp=2&pts=40&team=13');
    });
});

describe("'game-finder'", () => {
    test("is a preview flag, and 'bball-game-finder' is gone; off, every league's page is a 404 with no read", async () => {
        expect(FLAGS['game-finder']).toBe('preview');
        expect('bball-game-finder' in FLAGS).toBe(false);
        calls.length = 0;
        for (const l of ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const) expect(await prep('?pts=30', { preview: false }, l), l).toEqual({ notFound: true });
        expect(await prep('?pts=30', { preview: true, flagOverrides: { 'game-finder': false } }, 'nfl')).toEqual({ notFound: true });
        expect(calls).toEqual([]);
    });
    test('no threshold, no read', async () => {
        calls.length = 0;
        const r = await prep('?from=2025&to=2025');
        expect('body' in r && r.body).toBe(null);
        expect(calls).toEqual([]);
    });
    test("one read of the league's game finder: basketball's ESPN-keyed games schema, football's own", async () => {
        calls.length = 0;
        await prep('?pts=30&from=2025&to=2025');
        await prep('?pass_yds=300&from=2024&to=2024', on(), 'nfl');
        await prep('?rush_yds=150&from=2024&to=2024', on(), 'cfb');
        expect(calls.map(([base, endpoint]) => `${base} ${endpoint}`)).toEqual([
            'https://data.sportsdataverse.org/v1/wnba game_finder', 'https://data.sportsdataverse.org/v1/nfl game_finder', 'https://data.sportsdataverse.org/v1/cfb game_finder']);
    });
    test('a team and an opponent reach the read as team_id / opponent_team_id in every league; an unknown id never does', async () => {
        const asked = async (league: League, query: string) => { calls.length = 0; await prep(query, on(), league); return calls[0][2]; };
        expect(await asked('nba', '?pts=40&team=13&opp=2')).toMatchObject({ team_id: '13', opponent_team_id: '2', pts__gte: '40' });
        expect(await asked('nfl', '?pass_yds=300&team=12&opp=2')).toMatchObject({ team_id: '12', opponent_team_id: '2' });
        expect(await asked('cfb', '?rush_yds=150&team=333')).toMatchObject({ team_id: '333' });
        expect(await asked('wnba', '?pts=30&opp=20')).toMatchObject({ opponent_team_id: '20' });
        for (const l of ['mbb', 'wbb'] as const) expect(await asked(l, `?pts=30&team=${finderTeams(l)[0].id}`), l).toHaveProperty('team_id', String(finderTeams(l)[0].id));
        const q = await asked('nba', '?pts=40&team=99999&opp=abc');
        expect('team_id' in q || 'opponent_team_id' in q).toBe(false);
    });
    test('the bare finder is indexed; every filtered search is noindex', async () => {
        const at = async (query: string) => {
            const astro: any = { locals: on(), url: new URL(`https://gameonpaper.com/wnba/games/find${query}`), params: {}, response: { headers: new Headers() }, cache: { set: vi.fn() } };
            await prepareGameFinder(astro, 'wnba');
            return astro.response.headers.get('X-Robots-Tag');
        };
        expect(await at('')).toBeNull();
        expect(await at('?pts=30')).toBe('noindex');
        expect(await at('?unit=team&from=2023&to=2024')).toBe('noindex');
    });
    test('a failed read is the 503', async () => {
        read.fail = true;
        try { expect(await prep('?pts=30&from=2025&to=2025')).toEqual({ unavailable: true }); } finally { read.fail = false; }
    });
    test('an answer with rows but no totals or counts is the 503 too, never a page that cannot print them', async () => {
        read.bare = true;
        try { expect(await prep('?pts=30&from=2025&to=2025')).toEqual({ unavailable: true }); } finally { read.bare = false; }
    });
});

describe('the page', () => {
    test("30-point games: the total, the most-games table and every row are the route's", async () => {
        const body = FIX.player_pts30.body;
        const html = await render('?pts=30&from=2025&to=2025');
        expect(html).toMatch(new RegExp(`id="game-finder-summary"[^>]*>\\s*<span class="fw-bold numeral">${body.count}</span>`));
        const counts = section(html, 'game-finder-counts');
        const shown = [...counts.matchAll(/data-count-id="(\d+)"[\s\S]*?<td class="text-center numeral fw-bold">(\d+)<\/td>/g)].map((m) => [Number(m[1]), Number(m[2])]);
        expect(shown).toEqual(body.counts.map((c: any) => [c.id, c.games]));
        expect(shown[0][1]).toBeGreaterThan(1); // somebody has more than one 30-point game
        const games = section(html, 'game-finder-games');
        const ids = [...games.matchAll(/data-game-id="(\d+)"/g)].map((m) => Number(m[1]));
        expect(ids).toEqual(body.data.map((r: any) => r.game_id));
        // each row links its game page, and the threshold column is the bold one
        expect(games).toContain(`href="/wnba/game/${body.data[0].game_id}"`);
        expect(games).toMatch(new RegExp(`<td class="text-center numeral fw-bold">${body.data[0].pts}</td>`));
    });
    test('a sort alone is a search: the order reaches the read, its column shows in bold, and there is no "most games" table', async () => {
        const at = calls.length;
        const html = await render('?pts=30&from=2025&to=2025&sort=fga-low');
        expect(calls[at][2].order).toBe('fga');
        expect(headers(html)).toContain('Field goal attempts');
        expect(headers(html)).not.toContain('Free throw attempts');
        expect(html).toContain('<option value="fga-low" selected>');
        // no capture holds a search with no threshold: the 30-point answer stands in for one, for the page's own words
        const f = FIX.player_pts30;
        const alone = { league: 'wnba', query: { season_from: '2025', season_to: '2025' }, body: f.body };
        ALL.push(alone);
        try {
            const only = await render('?from=2025&to=2025&sort=pts');
            expect(calls.at(-1)![2]).toMatchObject({ order: '-pts' });
            expect(only).not.toContain('id="game-finder-counts"');
            expect(only).toMatch(/player games, 2025, by/);
            expect(only).toContain('the highest points first, newer games first on a tie');
        } finally { ALL.splice(ALL.indexOf(alone), 1); }
    });
    test("WNBA player names link the player page by the crosswalk's stats id; an unpaired player keeps a plain name", async () => {
        const body = FIX.player_pts30.body;
        const html = await render('?pts=30&from=2025&to=2025');
        for (const r of body.data.slice(0, 10)) {
            if (r.stats_player_id) expect(row(html, r.game_id)).toContain(`href="/wnba/players/${r.stats_player_id}?season=2025"`);
            else expect(row(html, r.game_id)).not.toContain('/wnba/players/');
        }
        expect(body.data.every((r: any) => r.stats_player_id)).toBe(true); // every 30-point scorer of 2025 is paired
        const c = body.counts[0];
        expect(section(html, 'game-finder-counts')).toContain(`href="/wnba/players/${c.stats_player_id}?season=2025"`);
    });
    test('the Tools menu links the finder in every league while the flag is on', async () => {
        const { default: Header } = await import('../src/components/Header.astro');
        const header = (league: League, flag: boolean) => container.renderToString(Header, {
            request: new Request(`https://gameonpaper.com${pathOf(league).replace('/games/find', '/')}`),
            locals: { league, preview: true, flagOverrides: { ...bballOnly(), 'game-finder': flag } } as unknown as App.Locals,
        });
        for (const l of ['wnba', 'nfl', 'cfb'] as const) {
            expect(await header(l, true), l).toContain(`<a href="${pathOf(l)}" class="dropdown-item" id="nav-game-finder">Game Finder</a>`);
            expect(await header(l, false), l).not.toContain('nav-game-finder');
        }
    });
    test('team games: team names link their team pages', async () => {
        const body = FIX.team_pts100_home_w.body;
        const html = await render('?unit=team&pts=100&from=2025&to=2025&ha=home&res=W');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> team games with 100+ PTS, 2025 (home, wins)`);
        expect(section(html, 'game-finder-counts')).toMatch(/<a href="\/wnba\/team\/\d+/);
        expect(headers(html)).not.toContain('Minutes');
        expect(headers(html)).toContain('Points');
    });
    test('playoff games carry the P badge; without a threshold the page shows the form and an example', async () => {
        const html = await render('?pts=20&reb=10&from=2025&to=2025&type=3');
        expect(section(html, 'game-finder-games')).toContain('title="Playoffs"><span aria-hidden="true">P</span><span class="visually-hidden">Playoffs</span>');
        const start = await render('');
        expect(start).toContain('id="game-finder-start"');
        expect(start).not.toContain('id="game-finder-games"');
    });
    test('one round: the Finals games only, named in the summary and picked in the select', async () => {
        const body = FIX.player_pts20_finals.body;
        const html = await render('?pts=20&from=2025&to=2025&type=finals');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> player games with 20+ PTS, 2025 (WNBA Finals), by`);
        expect(html).toContain('<option value="finals" selected>WNBA Finals</option>');
        expect(html).not.toContain('<option value="3" selected>');
        // Las Vegas against Phoenix, every row
        for (const g of body.data) expect(row(html, g.game_id)).toMatch(/(PHX|LV)<\/a>/);
        // football has no rounds to pick
        expect(await render('', on(), 'nfl')).not.toContain('<optgroup label="One');
        expect(await render('', on(), 'mbb')).toContain('<optgroup label="One NCAA tournament round">');
    });
    test("an API without the round filter (a 400) shows the form and says so, never an unfiltered list; any other failure is still the 503", async () => {
        read.status = 400;
        read.errorBody = JSON.stringify({ detail: "unknown parameter 'round'" });
        try {
            const html = await render('?pts=20&from=2025&to=2025&type=finals');
            expect(html).toContain('id="game-finder-no-rounds"');
            expect(html).toContain('href="/wnba/games/find?pts=20&amp;from=2025&amp;to=2025&amp;type=3"');
            expect(html).not.toContain('id="game-finder-games"');
            expect(html).not.toContain('id="game-finder-start"');
            expect(await prep('?pts=30&from=2025&to=2025')).toEqual({ unavailable: true });
            for (const errorBody of [JSON.stringify({ detail: "unknown parameter 'pts__gte'" }), 'Bad Request']) {
                read.errorBody = errorBody;
                expect(await prep('?pts=30&from=2025&to=2025&type=finals', on(), 'nba')).toEqual({ unavailable: true });
            }
            read.status = 503;
            read.errorBody = JSON.stringify({ detail: "unknown parameter 'round'" });
            expect(await prep('?pts=20&from=2025&to=2025&type=finals')).toEqual({ unavailable: true });
        } finally { read.status = 0; read.errorBody = ''; }
    });
    test("the Team and Opponent selects: the league's whole team list, the URL's picks selected, every league", async () => {
        const select = (html: string, id: string) => html.split(`id="${id}"`)[1]?.split('</select>')[0] ?? '';
        const picked = (html: string, id: string) => [...select(html, id).matchAll(/<option value="(\d*)" selected/g)].map((m) => m[1]);
        const nba = await render('?team=13&opp=2', on(), 'nba');
        expect(select(nba, 'game-finder-team')).toContain('name="team"');
        expect(select(nba, 'game-finder-opp')).toContain('name="opp"');
        expect([picked(nba, 'game-finder-team'), picked(nba, 'game-finder-opp')]).toEqual([['13'], ['2']]);
        expect([...select(nba, 'game-finder-team').matchAll(/<option value="\d+"/g)].length).toBe(finderTeams('nba').length);
        const nfl = await render('?team=12&opp=99999', on(), 'nfl');
        expect([picked(nfl, 'game-finder-team'), picked(nfl, 'game-finder-opp')]).toEqual([['12'], ['']]);
        expect(select(nfl, 'game-finder-team')).toContain('>Kansas City Chiefs</option>');
        for (const l of ['cfb', 'wnba', 'mbb', 'wbb'] as const) {
            const html = await render('', on(), l);
            expect(picked(html, 'game-finder-team'), l).toEqual(['']);
            expect([...select(html, 'game-finder-opp').matchAll(/<option value="\d+"/g)].length, l).toBe(finderTeams(l).length);
        }
    });
    test('a search with a team and an opponent says so', async () => {
        const { body, query } = FIX.team_pts100_home_w;
        // the fixture's own answer relabelled as asked with Atlanta (20) against Chicago (19), and put back: the mock matches the query
        Object.assign(query, { team_id: '20', opponent_team_id: '19' });
        try {
            const html = await render('?unit=team&pts=100&from=2025&to=2025&ha=home&res=W&team=20&opp=19');
            expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> team games with 100+ PTS, 2025 (Atlanta Dream, vs Chicago Sky, home, wins)`);
        } finally { delete query.team_id; delete query.opponent_team_id; }
    });
});

describe('football (sdv-db #372)', () => {
    test("NFL 300-yard passers: the route's totals and counts, player and game links, the passing columns, the kickoff's US day", async () => {
        const body = FB.nfl_player_pass_yds300.body;
        const html = await render('?pass_yds=300&from=2024&to=2024', on(), 'nfl');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> player games with 300+ PASS YDS, 2024, by <span class="numeral">${body.entities}</span> players.`);
        const counts = section(html, 'game-finder-counts');
        expect([...counts.matchAll(/data-count-id="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(body.counts.map((c: any) => c.id));
        expect(counts).toContain(`href="/nfl/players/${body.counts[0].id}?season=2024"`);
        expect([...section(html, 'game-finder-games').matchAll(/data-game-id="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(body.data.map((r: any) => r.game_id));
        // Kirk Cousins' 509 yards: Thursday night, 2024-10-04T00:15Z, so October 3 in the US
        const r = body.data[0];
        expect([r.athlete_display_name, r.pass_yds, r.game_date]).toEqual(['Kirk Cousins', 509, '2024-10-04T00:15:00.000Z']);
        expect(row(html, r.game_id)).toContain(`href="/nfl/players/${r.athlete_id}?season=2024"`);
        expect(row(html, r.game_id)).toContain(`href="/nfl/game/${r.game_id}"`);
        expect(row(html, r.game_id)).toContain('Oct 3, 2024');
        expect(row(html, r.game_id)).toContain('W <span class="numeral">36-30</span> vs TB');
        // only the category a threshold is in: the five passing columns
        expect(headers(html)).toEqual(['Completions', 'Pass attempts', 'Passing yards', 'Passing touchdowns', 'Interceptions thrown']);
        // the form folds the categories, the passing one open
        expect(html).toMatch(/<details class="col-12" data-group="Passing" open/);
        expect(html).not.toMatch(/<details class="col-12" data-group="Kicking" open/);
    });
    test('thresholds in two NFL categories show both; the first sets the order', async () => {
        const body = FB.nfl_player_rec8_rec_yds100.body;
        const html = await render('?rec=8&rec_yds=100&from=2024&to=2024', on(), 'nfl');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> player games with 8+ REC, 100+ REC YDS, 2024`);
        expect(headers(html)).toEqual(['Receptions', 'Receiving yards', 'Receiving touchdowns', 'Targets']);
    });
    test('college: players link /players and /game, the CFB form has no NFL-only fields and offers the coach unit', async () => {
        const body = FB.cfb_player_rush_yds150.body;
        const html = await render('?rush_yds=150&from=2024&to=2024', on(), 'cfb');
        const r = body.data[0];
        expect(row(html, r.game_id)).toContain(`href="/players/${r.athlete_id}?season=2024"`);
        expect(row(html, r.game_id)).toContain(`href="/game/${r.game_id}"`);
        expect(html).not.toContain('name="targets"');
        expect(html).not.toContain('name="qb_hits"');
        expect(html).toContain('<option value="coach"');
    });
    test('college bowl games: the team unit, the Postseason badge, team pages', async () => {
        const body = FB.cfb_team_total_yds500_post.body;
        const html = await render('?unit=team&total_yds=500&from=2024&to=2024&type=3', on(), 'cfb');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> team games with 500+ YDS, 2024 (postseason)`);
        expect(section(html, 'game-finder-games')).toContain('title="Postseason"><span aria-hidden="true">P</span><span class="visually-hidden">Postseason</span>');
        expect(section(html, 'game-finder-counts')).toContain(`href="/team/${body.counts[0].id}"`);
        expect(headers(html)).toEqual(['Total yards', 'Passing yards', 'Rushing yards', 'Rushes', 'Completions', 'Pass attempts', 'First downs']);
        // a team row: the full name from sm up, the abbreviation on a phone
        const r = body.data[0];
        expect(row(html, r.game_id)).toContain(`<span class="d-none d-sm-inline">${r.team_display_name}</span><span class="d-sm-none">${r.team_abbreviation}</span>`);
    });
    test("a meme-list team (ESPN 61) is lowercased wherever it is named: its row, its count, as an opponent (none in the fixture's bowls, so one row and count are relabelled here and put back)", async () => {
        const body = FB.cfb_team_total_yds500_post.body;
        const [r, s, c] = [body.data[0], body.data[1], body.counts[0]];
        const saved = [{ ...r }, { ...s }, { ...c }];
        Object.assign(r, { team_id: 61, team_display_name: 'Georgia Bulldogs', team_abbreviation: 'UGA' });
        Object.assign(s, { opponent_team_id: 61, opponent_team_abbreviation: 'UGA' });
        Object.assign(c, { id: 61, name: 'Georgia Bulldogs' });
        try {
            const html = await render('?unit=team&total_yds=500&from=2024&to=2024&type=3', on(), 'cfb');
            expect(row(html, r.game_id)).toContain('<span class="d-none d-sm-inline">georgia bulldogs</span><span class="d-sm-none">uga</span>');
            expect(row(html, s.game_id)).toMatch(/ (vs|@) uga<\/a>/);
            expect(section(html, 'game-finder-counts')).toContain('<a href="/team/61">georgia bulldogs</a>');
        } finally { Object.assign(r, saved[0]); Object.assign(s, saved[1]); Object.assign(c, saved[2]); }
    });
    test('NFL team games at home', async () => {
        const body = FB.nfl_team_pts35_home.body;
        const html = await render('?unit=team&pts=35&from=2024&to=2024&ha=home', on(), 'nfl');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> team games with 35+ PTS, 2024 (home), by <span class="numeral">${body.entities}</span> teams.`);
        expect(section(html, 'game-finder-counts')).toContain(`href="/nfl/team/${body.counts[0].id}"`);
    });
    // sdv-db's NFL schedule marks a finished tie team_winner false for both sides (result > 0 / result < 0), so the level score
    // decides, not the winner flag
    test('a tie reads T, not L (2024 had none at 35+, so one row is levelled here and put back)', async () => {
        const r = FB.nfl_team_pts35_home.body.data[0];
        const saved = { ...r };
        Object.assign(r, { opponent_team_score: r.team_score, team_winner: false });
        try {
            const html = await render('?unit=team&pts=35&from=2024&to=2024&ha=home', on(), 'nfl');
            expect(row(html, r.game_id)).toMatch(new RegExp(`>T <span class="numeral">${r.team_score}-${r.team_score}</span>`));
        } finally { Object.assign(r, saved); }
    });
});

describe('the coach unit (sdv-db #372)', () => {
    test("NFL coaches: the count id is the coach's name (nflverse has no id), shown as plain text, never a link", async () => {
        const body = FB.nfl_coach_pts30.body;
        expect(typeof body.counts[0].id).toBe('string');
        const html = await render('?unit=coach&pts=30&from=2024&to=2024', on(), 'nfl');
        // the coach caveat and the closing sentence stay two sentences (a JSX expression ending a line drops the space after it)
        expect(section(html, 'game-finder-method').replace(/\s+/g, ' ')).toContain('left out, never guessed. The totals');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> coach games with 30+ PTS, 2024, by <span class="numeral">${body.entities}</span> coaches.`);
        const counts = section(html, 'game-finder-counts');
        expect(counts).toContain(`<td class="text-start">${body.counts[0].name}</td>`);
        expect(counts).not.toContain('<a ');
        const r = body.data[0];
        expect(row(html, r.game_id)).toContain(`${r.coach}<span class="text-muted small ms-1">${r.team_abbreviation}</span>`);
        expect(html).toContain('<option value="coach" selected');
        expect(html).toContain('an interim coach is credited from the first game after the change');
        expect(html).not.toContain('Coaches start with');
    });
    test("NBA and WNBA coaches: the stats coach id; Memphis 2025's mid-season change splits its 120-point games", async () => {
        const nba = FB.nba_coach_pts120.body;
        expect(nba.counts.map((c: any) => [c.id, c.name, c.games])).toEqual([[203624, 'Taylor Jenkins', 43], [1642453, 'Tuomas Iisalo', 6]]);
        const html = await render('?unit=coach&pts=120&from=2025&to=2025', on(), 'nba');
        expect([...section(html, 'game-finder-counts').matchAll(/data-count-id="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([203624, 1642453]);
        const wnba = FB.wnba_coach_pts90.body;
        const w = await render('?unit=coach&pts=90&from=2025&to=2025', on(), 'wnba');
        expect(w).toContain(`<span class="fw-bold numeral">${wnba.count}</span> coach games with 90+ PTS, 2025`);
        expect(w).toContain('span fits is left out, never guessed');
        expect(w).not.toContain('interim');
    });
    test("college football coaches: the count id is the coach's name, and the note says where coaches start", async () => {
        const body = CC.cfb_coach_pts40.body;
        const html = await render('?unit=coach&pts=40&from=2024&to=2024', on(), 'cfb');
        expect(html).toContain(`<span class="fw-bold numeral">${body.count}</span> coach games with 40+ PTS, 2024, by <span class="numeral">${body.entities}</span> coaches.`);
        const counts = section(html, 'game-finder-counts');
        expect(counts).toContain(`<td class="text-start">${body.counts[0].name}</td>`);
        expect(counts).not.toContain('<a ');
        expect(html).toContain('<option value="coach" selected');
        expect(section(html, 'game-finder-method').replace(/\s+/g, ' ')).toContain('Coaches start with the 2004 season. The totals');
        expect(html).toContain('(a bowl waits for the update, since coaches often leave before it)');
        // Each row carries its own W or L (both teams of a game can be listed)
        const labels = [...section(html, 'game-finder-games').matchAll(/data-game-id="(\d+)"[\s\S]*?>(W|L|T|) <span/g)].map((m) => [m[1], m[2]]);
        expect(labels).toEqual(body.data.map((r: any) => [String(r.game_id), r.team_winner ? 'W' : 'L']));
    });
    test("college basketball coaches: a mid-season change splits the team's 80-point games between the two", async () => {
        const men = CC.mbb_coach_pts80.body;
        expect(men.counts.map((c: any) => [c.id, c.name, c.games])).toEqual([['37775', 'Chris Holtmann', 6], ['2970540', 'Jake Diebler', 4]]);
        const html = await render('?unit=coach&pts=80&from=2024&to=2024', on(), 'mbb');
        expect([...section(html, 'game-finder-counts').matchAll(/data-count-id="(\d+)"/g)].map((m) => m[1])).toEqual(['37775', '2970540']);
        const r = men.data[0];
        expect(row(html, r.game_id)).toContain(`${r.coach}<span class="text-muted small ms-1">${r.team_abbreviation}</span>`);
        expect(html).toContain('Coaches start with the 2009-10 season.');
        const women = CC.wbb_coach_pts80.body;
        expect(women.counts.map((c: any) => [c.name, c.games])).toEqual([['Gavin Petersen', 6], ['Lynne Roberts', 3]]);
        const w = await render('?unit=coach&pts=80&from=2025&to=2025', on(), 'wbb');
        expect(w).toContain(`<span class="fw-bold numeral">${women.count}</span> coach games with 80+ PTS, 2024-25`);
        expect(w).toContain('Coaches start with the 2010-11 season.');
        expect(w).not.toContain('a bowl waits');
    });
});
