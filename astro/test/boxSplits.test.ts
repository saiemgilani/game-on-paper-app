// ACC-2026-0227: the game page's player box by period and with garbage time left out, behind 'bball-box-splits'. The rows
// (fixtures/README.md: box-splits.json.gz) are sportsdataverse-py's own `game_player_box_splits` rows for the two finals
// whose page payloads are committed; the reads, the sums against the same games' box scores, the route's gate and the page.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/box-splits.json.gz', import.meta.url))).toString());
const api = vi.hoisted(() => ({ calls: [] as { schema: string; table: string; query: Record<string, string> }[], fix: null as any, splits: null as any, fail: false }));
vi.mock('../src/resources/gameStory', () => ({ retrieveGameStory: async () => null }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (source: { schema: string }, table: string, query: Record<string, string>, ttl: (page: { data: unknown[] }) => number) => {
        api.calls.push({ schema: source.schema, table, query, ...(table === 'schedule_crosswalk' ? { ttl: ttl({ data: api.fix.crosswalk }) }
            : table === 'game_player_box_splits' ? { ttl: ttl({ data: api.splits ?? api.fix.splits }) } : {}) });
        if (api.fail && table === 'game_player_box_splits') throw new Error('down');
        if (table === 'game_player_box_splits') return api.splits ?? api.fix.splits;
        if (table === 'schedule_crosswalk') return api.fix.crosswalk;
        if (table === 'ncaa_team_box' || table === 'ncaa_player_box') return api.fix.box;
        if (table === 'player_crosswalk' || table === 'ncaa_player_crosswalk') return api.fix.roster[Number(query.espn_team_id) === api.fix.homeId ? 'home' : 'away'];
        throw new Error(`unexpected table ${table}`);
    },
}));
const sched = vi.fn(), rows = vi.fn();
vi.mock('../src/resources/nbaGames', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaGames')>()), retrieveNbaSchedule: (...a: unknown[]) => sched(...a), retrieveNbaGameRows: (...a: unknown[]) => rows(...a) }));
vi.mock('../src/resources/gameLines', async (orig) => ({ ...(await orig<typeof import('../src/resources/gameLines')>()), retrieveGameLine: async () => null }));

import NbaGamePage from '../src/components/nba/game/NbaGamePage.astro';
import { retrieveBoxSplits, splitCheck } from '../src/resources/boxSplits';
import { fromDataApi, type NbaGame } from '../src/resources/nbaGame';
import { prepareBasketballGame } from '../src/routes/basketball/game';
import { boxSplitView, pickFrom, splitClock, type BoxSplitPick, type BoxSplitRow } from '../src/utils/boxSplits';
import { FLAGS } from '../src/utils/features';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

type Lg = 'nba' | 'mbb';
const payload = (lg: Lg) => JSON.parse(readFileSync(new URL(`./fixtures/${lg}/game_${FIX[lg].espnGameId}_api.json`, import.meta.url)).toString());
const gameOf = (lg: Lg): NbaGame => fromDataApi(payload(lg), lg);
const read = (lg: Lg) => { api.fix = FIX[lg]; return retrieveBoxSplits(lg, FIX[lg].season, FIX[lg].espnGameId, FIX[lg].homeId, FIX[lg].awayId); };
const nbaClock = splitClock('nba', FIX.nba.season);
const mbbClock = splitClock('mbb', FIX.mbb.season, 2, 3);
const players = (g: NbaGame) => ({ home: g.home.players, away: g.away.players });
beforeEach(() => { api.calls.length = 0; api.fix = FIX.nba; api.splits = null; api.fail = false; });

describe('retrieveBoxSplits', () => {
    test('missing NBA mapping retries with the split page until the real game ID arrives', async () => {
        const { nba } = FIX;
        for (const crosswalk of [[], ...[null, '0', ' ', '-1', '1e3'].map(nba_game_id => [{ ...nba.crosswalk[0], nba_game_id }])]) {
            api.fix = { ...nba, crosswalk };
            expect(await retrieveBoxSplits('nba', nba.season, nba.espnGameId, nba.homeId, nba.awayId)).toEqual([]);
            expect(api.calls.at(-1)).toMatchObject({ table: 'schedule_crosswalk', ttl: 60 });
        }
        const mapping = nba.crosswalk[0];
        for (const id of [null, '0', '1e3', -1, mapping.nba_away_team_id]) {
            api.fix = { ...nba, crosswalk: [{ ...mapping, nba_home_team_id: id }] };
            await expect(retrieveBoxSplits('nba', nba.season, nba.espnGameId, nba.homeId, nba.awayId)).rejects.toThrow('Invalid team mapping');
            expect(api.calls.at(-1)).toMatchObject({ table: 'schedule_crosswalk', ttl: 60 });
        }
        expect(await read('nba')).toHaveLength(nba.splits.length);
        expect(api.calls.filter(c => c.table === 'schedule_crosswalk').at(-1)).toMatchObject({ ttl: 21600 });
    });
    test('NBA: the league game id, every row but the whole-game family, each row with its side and ESPN id', async () => {
        const got = await read('nba');
        const c = api.calls.find((x) => x.table === 'game_player_box_splits')!;
        expect(c.query).toMatchObject({ season: '2025', game_id: FIX.nba.crosswalk[0].nba_game_id, family__ne: 'all' });
        expect(got).toHaveLength(FIX.nba.splits.length);
        expect(got.filter((r) => r.espn === null)).toEqual([]);
        expect(new Set(got.map((r) => `${r.team_id} ${r.side}`))).toEqual(new Set(['1610612753 home', '1610612737 away']));
    });
    test.each(['period', 'garbage'])('NBA: an unexpected %s team cannot keep the six-hour TTL', async family => {
        const { nba } = FIX;
        const home = nba.crosswalk[0].nba_home_team_id;
        api.splits = nba.splits.map((r: BoxSplitRow) => r.family === family && r.team_id === home
            ? { ...r, team_id: nba.homeId } : r);
        await expect(read('nba')).rejects.toThrow('Unexpected team');
        expect(api.calls.find(c => c.table === 'game_player_box_splits')).toMatchObject({ ttl: 60 });
        api.splits = nba.splits;
        expect(await read('nba')).toHaveLength(nba.splits.length);
        expect(api.calls.filter(c => c.table === 'game_player_box_splits').at(-1)).toMatchObject({ ttl: 21600 });
    });
    test("men's college: the contest id, and a player the crosswalk misses keeps the box's name", async () => {
        const got = await read('mbb');
        expect(api.calls.find((x) => x.table === 'game_player_box_splits')!.query.game_id).toBe('6456375');
        expect(new Set(got.map((r) => r.side))).toEqual(new Set(['home', 'away']));
        const drop = String(got[0].player_id), roster = FIX.mbb.roster;
        api.fix = { ...FIX.mbb, roster: { home: roster.home.filter((r: any) => String(r.ncaa_player_id) !== drop), away: roster.away.filter((r: any) => String(r.ncaa_player_id) !== drop) } };
        const again = await retrieveBoxSplits('mbb', 2026, FIX.mbb.espnGameId, FIX.mbb.homeId, FIX.mbb.awayId);
        const his = again.filter((r) => String(r.player_id) === drop);
        expect(his.length).toBeGreaterThan(0);
        expect(his.every((r) => r.espn === null && !!r.name)).toBe(true);
    });
    test('a player on both season rosters keeps the game-side identity and box label', async () => {
        const { nba } = FIX;
        const original = await read('nba');
        const home = original.find(r => r.side === 'home' && r.family === 'period' && r.seconds > 0)!;
        const record = nba.roster.home.find((p: { nba_player_id: number }) => String(p.nba_player_id) === String(home.player_id));
        expect(record.espn_athlete_id.toString()).toBe(home.espn);
        api.fix = { ...nba, roster: { home: nba.roster.home, away: [...nba.roster.away, record] } };
        const got = await retrieveBoxSplits('nba', nba.season, nba.espnGameId, nba.homeId, nba.awayId);
        const game = gameOf('nba');
        const line = boxSplitView(got, players(game), home.period, nbaClock)?.lines?.home.find(r => r.player_id === home.player_id);
        expect(line?.label).toBe(game.home.players.find(p => String(p.athlete_id) === home.espn)!.name);
        expect(got).toEqual(original);
    });
    test.each(['nba', 'mbb'] as const)('%s: contradictory IDs cannot move a period onto another player', async lg => {
        const sample = FIX[lg], original = await read(lg);
        const col = lg === 'nba' ? 'nba_player_id' : 'ncaa_player_id';
        const played = new Set(original.filter(r => r.side === 'home' && r.seconds > 0).map(r => String(r.player_id)));
        const home = sample.roster.home;
        const [one, two] = home.filter((r: any) => played.has(String(r[col])) && r.espn_athlete_id);
        expect(one.espn_athlete_id).not.toBe(two.espn_athlete_id);
        const reload = () => retrieveBoxSplits(lg, sample.season, sample.espnGameId, sample.homeId, sample.awayId);
        api.fix = { ...sample, roster: { ...sample.roster, home: [...home, one] } };
        expect(await reload()).toEqual(original);
        const conflict = { ...one, espn_athlete_id: two.espn_athlete_id };
        for (const records of [[conflict, ...home], [...home, conflict]]) {
            api.fix = { ...sample, roster: { ...sample.roster, home: records } };
            const got = await reload();
            expect(got).toEqual(original.map(r => r.side === 'home' && [one, two].some(p => String(p[col]) === String(r.player_id))
                ? { ...r, espn: null } : r));
        }
    });
    test('a mapping only on the wrong roster cannot transfer a team or erase a period', async () => {
        const { nba } = FIX;
        api.fix = { ...nba, roster: { home: [], away: [...nba.roster.away, ...nba.roster.home] } };
        const got = await retrieveBoxSplits('nba', nba.season, nba.espnGameId, nba.homeId, nba.awayId);
        expect(got).toHaveLength(nba.splits.length);
        const home = got.filter(r => r.team_id === nba.crosswalk[0].nba_home_team_id);
        expect(home.length).toBeGreaterThan(0);
        expect(home.every(r => r.side === 'home' && r.espn === null)).toBe(true);
        api.splits = [{ ...nba.splits[0], team_id: nba.homeId }];
        await expect(read('nba')).rejects.toThrow('Unexpected team');
    });
    test.each(['nba', 'mbb'] as const)('%s: reject another partition and duplicates while allowing an unpublished game', lg => {
        const sample = FIX[lg];
        const id = lg === 'nba' ? sample.crosswalk[0].nba_game_id : sample.box[0].contest_id;
        const data = sample.splits.map((row: BoxSplitRow) => ({ ...row, season: sample.season, game_id: id }));
        const check = splitCheck(sample.season, id);
        expect(check({ data, count: data.length, next: null })).toBe(true);
        expect(check({ data: [], count: 0, next: null })).toBe(true);
        expect(check({ data: [], count: 0, next: 'more' })).toBe(false);
        expect(check({ data: [data[0], data[0]], count: 2, next: null })).toBe(false);
        for (const bad of [{ game_id: sample.espnGameId }, { season: sample.season - 1 }, { period: 0 }, { seconds: null }, { seconds: -1 }, { seconds: "60" }])
            expect(check({ data: [{ ...data[0], ...bad }], count: 1, next: null })).toBe(false);
    });
    test('an unmapped game is no rows and no split read; a failed or capped read rejects', async () => {
        api.fix = { ...FIX.nba, crosswalk: [] };
        expect(await retrieveBoxSplits('nba', 2025, '1', 19, 1)).toEqual([]);
        expect(api.calls.map((c) => c.table)).toEqual(['schedule_crosswalk']);
        api.splits = Array.from({ length: 600 }, () => FIX.nba.splits[0]);
        await expect(read('nba')).rejects.toThrow('cap');
        api.fail = true;
        await expect(read('nba')).rejects.toThrow('down');
    });
});

describe('boxSplitView', () => {
    test.each(['nba', 'mbb'] as const)('%s: the periods add up to the official box, player by player', async (lg) => {
        const got = await read(lg), game = gameOf(lg);
        for (const side of ['home', 'away'] as const) for (const p of game[side].players) {
            const his = got.filter((r) => r.family === 'period' && r.espn === String(p.athlete_id));
            if (!p.minutes) { expect(his.reduce((t, r) => t + r.seconds, 0), p.name).toBe(0); continue; }
            const total = (k: keyof BoxSplitRow) => his.reduce((t, r) => t + Number(r[k]), 0);
            expect(total('points'), p.name).toBe(p.points);
            expect([total('fgm'), total('fga')], p.name).toEqual(p.fg.split('-').map(Number));
            expect(Math.abs(total('seconds') / 60 - p.minutes), p.name).toBeLessThan(1.1); // ESPN rounds to whole minutes
        }
    });
    test('garbage time: 3.9 minutes of the play-in, and the two halves of the split make the whole box', async () => {
        const got = await read('nba'), game = gameOf('nba'), view = boxSplitView(got, players(game), 'out', nbaClock)!;
        expect(view.garbageMinutes).toBeCloseTo(3.87, 2);
        expect(view.periods).toEqual([1, 2, 3, 4]);
        const out = [...view.lines!.home, ...view.lines!.away].reduce((t, r) => t + r.points, 0);
        const garbage = got.filter((r) => r.split === 'garbage_time').reduce((t, r) => t + r.points, 0);
        expect(garbage).toBeGreaterThan(0);
        expect(out + garbage).toBe(95 + 120);
        // the same order as the whole-game box: starters first
        expect(view.lines!.home.slice(0, 5).map((r) => r.label).sort()).toEqual(game.home.players.filter((p) => p.starter).map((p) => p.name).sort());
    });
    test('no choice the game cannot answer', async () => {
        const nba = await read('nba'), mbb = await read('mbb');
        const n = players(gameOf('nba')), m = players(gameOf('mbb'));
        expect(boxSplitView([], n, 1, nbaClock)).toBeUndefined();
        expect(boxSplitView(nba, n, 7, nbaClock)).toMatchObject({ pick: null, lines: null });
        expect(boxSplitView(mbb, m, 'out', mbbClock)).toMatchObject({ periods: [1, 2, 3], garbageMinutes: null, pick: null, lines: null }); // one overtime, no garbage time
        // some of the game unclassified: "out" would leave out more than garbage time
        const cut = nba.filter((r, i) => !(r.split === 'not_garbage_time' && i === nba.findIndex((x) => x.split === 'not_garbage_time')));
        expect(boxSplitView(cut, n, 'out', nbaClock)).toMatchObject({ garbageMinutes: null, pick: null });
        // the same for one basket with no flag, its minutes all there
        const at = nba.findIndex((x) => x.split === 'not_garbage_time' && x.points >= 2);
        const basket = nba.map((r, i) => (i === at ? { ...r, points: r.points - 2, fgm: r.fgm - 1, fga: r.fga - 1 } : r));
        expect(boxSplitView(basket, n, 'out', nbaClock)).toMatchObject({ garbageMinutes: null, pick: null });
        // The game totals still match after a basket is credited to a teammate.
        const other = nba.findIndex((r, i) => i !== at && r.split === 'not_garbage_time' && r.team_id === nba[at].team_id);
        expect(other).toBeGreaterThanOrEqual(0);
        const moved = basket.map((r, i) => i === other ? { ...r, points: r.points + 2, fgm: r.fgm + 1, fga: r.fga + 1 } : r);
        expect(boxSplitView(moved, n, 'out', nbaClock)).toMatchObject({ garbageMinutes: null, pick: null });
        expect(boxSplitView(moved, n, 1, nbaClock)?.lines).toBeTruthy();
        // a player neither the crosswalk nor the box can name still counts, last on his team
        const anon = nba.map((r) => (r.espn === nba[0].espn ? { ...r, espn: null } : r));
        const lines = boxSplitView(anon, n, 1, nbaClock)!.lines![nba[0].side];
        expect(lines.at(-1)!.label).toBe('Name not matched');
    });
    test('the address: a period wins over garbage time, anything else is the whole game', () => {
        const pick = (q: string) => pickFrom(new URLSearchParams(q), 'garbage');
        expect([pick('period=2'), pick('period=2&garbage=out'), pick('garbage=out'), pick('garbage=in'), pick('period=0'), pick('period=x'), pick('')]).toEqual([2, 2, 'out', null, null, null, null]);
    });
});

function fakeAstro(locals: Record<string, unknown>, search = '') {
    const cache: unknown[] = [], headers = new Headers();
    return { astro: { params: { id: '401766458' }, url: new URL(`https://gameonpaper.com/nba/game/401766458${search}`), locals: { ...locals, flagOverrides: bballOnly('bball-box-splits') }, cache: { set: (v: unknown) => cache.push(v) }, response: { headers } } as any, cache, headers };
}
describe('prepareBasketballGame', () => {
    const go = (astro: any) => { sched.mockResolvedValueOnce(payload('nba').schedule[0]); rows.mockResolvedValueOnce(payload('nba')); return prepareBasketballGame(astro, 'nba'); };
    beforeEach(() => { sched.mockReset(); rows.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
    test('a preview flag: off, nothing is read and no key is there', async () => {
        expect(FLAGS['bball-box-splits']).toBe('preview');
        expect('boxSplits' in (await go(fakeAstro({}, '?period=2').astro))).toBe(false);
        expect(api.calls.filter((c) => c.table === 'game_player_box_splits')).toEqual([]);
    });
    test('on: the rows and what was asked for', async () => {
        const r = await go(fakeAstro({ preview: true }, '?period=2').astro) as any;
        expect(r.boxSplits.asked).toBe(2);
        expect(r.boxSplits.rows).toHaveLength(FIX.nba.splits.length);
    });
    test.each(['nba', 'mbb'] as const)('a missing %s player leaves only balanced periods available', async league => {
        const sample = FIX[league];
        const period = league === 'nba' ? 2 : 3; // the college capture went to overtime
        const dropped = sample.splits.find((row: BoxSplitRow) => row.period === period && row.seconds > 0);
        api.splits = sample.splits.filter((r: BoxSplitRow) => r !== dropped);
        const rows = await read(league);
        expect(api.calls.find(c => c.table === 'game_player_box_splits')).toMatchObject({ ttl: 60 });
        expect(new Set(rows.filter(r => r.period === period).map(r => r.team_id)).size).toBe(2);
        expect(boxSplitView(rows, players(gameOf(league)), period, league === 'nba' ? nbaClock : mbbClock)).toMatchObject({
            pick: null, periods: league === 'nba' ? [1, 3, 4] : [1, 2], garbageMinutes: null,
        });
    });
    test.each([
        { league: 'nba', period: 1, missing: ['1627777', '203914'], clock: nbaClock },
        { league: 'mbb', period: 3, missing: ['10241414', '9997926'], clock: mbbClock },
    ] as const)('symmetric $league omissions are short against the period clock', async ({ league, period, missing, clock }) => {
        const removed = FIX[league].splits.filter((r: BoxSplitRow) =>
            r.period === period && missing.some(id => id === String(r.player_id)));
        expect(removed).toHaveLength(2);
        expect(removed[0].seconds).toBe(removed[1].seconds);
        expect(removed[0].team_id).not.toBe(removed[1].team_id);
        api.splits = FIX[league].splits.filter((row: BoxSplitRow) => !removed.includes(row));
        const rows = await read(league);
        expect(api.calls.find(c => c.table === 'game_player_box_splits')).toMatchObject({ ttl: 60 });
        expect(boxSplitView(rows, players(gameOf(league)), period, clock)).toMatchObject({
            pick: null, periods: league === 'nba' ? [2, 3, 4] : [1, 2], garbageMinutes: null,
        });
    });
    test.each([
        { league: 'nba', period: 1, seconds: 720, clock: nbaClock },
        { league: 'mbb', period: 2, seconds: 1200, clock: mbbClock },
        { league: 'mbb', period: 3, seconds: 300, clock: mbbClock },
    ] as const)('one player cannot exceed the $league period $period clock even with balanced team totals', async ({ league, period, seconds, clock }) => {
        const splits = FIX[league].splits;
        const full = splits.find((r: BoxSplitRow) => r.period === period && r.seconds === seconds);
        const teammate = splits.find((r: BoxSplitRow) => r.period === period && r.team_id === full.team_id && r !== full && r.seconds > 1);
        expect(teammate).toBeDefined();
        api.splits = splits.map((r: BoxSplitRow) => r === full ? { ...r, seconds: seconds + 1 }
            : r === teammate ? { ...r, seconds: r.seconds - 1 } : r);
        const rows = await read(league);
        expect(api.calls.find(c => c.table === 'game_player_box_splits')).toMatchObject({ ttl: 60 });
        expect(boxSplitView(rows, players(gameOf(league)), period, clock)).toMatchObject({
            pick: null, periods: (league === 'nba' ? [1, 2, 3, 4] : [1, 2, 3]).filter(p => p !== period), garbageMinutes: null,
        });
    });
    test.each([
        { league: 'nba', period: 1, seconds: 720, clock: nbaClock },
        { league: 'mbb', period: 3, seconds: 300, clock: mbbClock },
    ] as const)('a $league player cannot use the same period clock twice across teams', async ({ league, period, seconds, clock }) => {
        const splits: BoxSplitRow[] = FIX[league].splits;
        const full = splits.find(r => r.period === period && r.seconds === seconds)!;
        const opponent = splits.find(r => r.period === period && r.team_id !== full.team_id && r.seconds > 0)!;
        // Change only the identity, keeping every row and both team clocks intact.
        const id = typeof full.player_id === 'string' ? Number(full.player_id) : String(full.player_id);
        api.splits = splits.map(r => r === opponent ? { ...r, player_id: id } : r);
        const rows = await read(league);
        expect(api.calls.find(c => c.table === 'game_player_box_splits')).toMatchObject({ ttl: 60 });
        expect(boxSplitView(rows, players(gameOf(league)), period, clock)).toMatchObject({
            pick: null, periods: league === 'nba' ? [2, 3, 4] : [1, 2], garbageMinutes: null,
        });
    });
    test('one-sided periods retry without hiding complete quarters or offering a partial split', async () => {
        const home = FIX.nba.crosswalk[0].nba_home_team_id;
        api.splits = FIX.nba.splits.filter((r: any) => r.period !== 2 || String(r.team_id) === String(home));
        const { astro, cache } = fakeAstro({ preview: true }, '?period=2');
        const result = await go(astro) as any;
        expect(result.boxSplits.rows.some((r: any) => r.period === 2)).toBe(true);
        expect(boxSplitView(result.boxSplits.rows, players(gameOf('nba')), 2, nbaClock)).toEqual({
            periods: [1, 3, 4], pick: null, garbageMinutes: null, lines: null,
        });
        expect(cache.at(-1)).toMatchObject({ maxAge: 60, swr: 0 });
        expect(api.calls.find(c => c.table === 'game_player_box_splits')).toMatchObject({ ttl: 60 });
    });
    test('an empty split partition keeps the final and retries the document without stale time', async () => {
        api.splits = [];
        const { astro, cache } = fakeAstro({ preview: true }, '?period=2');
        const result = await go(astro) as any;
        expect(result.boxSplits).toEqual({ rows: [], asked: 2 });
        expect(cache.at(-1)).toMatchObject({ maxAge: 60, swr: 0 });
        api.splits = FIX.nba.splits;
        const next = fakeAstro({ preview: true }, '?period=2');
        expect((await go(next.astro) as any).boxSplits.rows).toHaveLength(FIX.nba.splits.length);
        expect(next.cache.at(-1)).not.toMatchObject({ maxAge: 60 });
    });
    test('on, a failed read: the page renders and is not cached', async () => {
        api.fail = true;
        const { astro, cache } = fakeAstro({ preview: true }, '?period=2');
        expect((await go(astro) as any).boxSplits).toEqual({ rows: null, asked: 2 });
        expect(cache.at(-1)).toBe(false);
    });
});

describe('the Players panel', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = async (lg: Lg, boxSplits?: { rows: BoxSplitRow[] | null; asked: BoxSplitPick }) =>
        withoutRoot(await container.renderToString(NbaGamePage, { props: { game: gameOf(lg), ...(boxSplits ? { boxSplits } : {}) }, locals: { league: lg } as App.Locals })).replace(/ uid="[^"]*"/g, '');
    const table = (html: string, id: string) => html.split(`id="${id}"`)[1].split('</table>')[0];
    test('no rows, or the flag off: the page as it was', async () => {
        const off = await page('nba');
        expect(await page('nba', { rows: [], asked: 2 })).toBe(off);
        expect(off).not.toContain('box-split');
    });
    test('the whole game: only the choice is new', async () => {
        const html = await page('nba', { rows: await read('nba'), asked: null });
        expect(html.match(/<option value="\/nba\/game\/401766458[^"]*"/g)).toEqual(['', '?garbage=out', '?period=1', '?period=2', '?period=3', '?period=4'].map((q) => `<option value="/nba/game/401766458${q}#players"`));
        expect(html.replace(/<div class="d-flex flex-wrap align-items-center gap-2 mb-2" id="box-splits"[\s\S]*?<\/div>/, '')).toBe(await page('nba'));
    });
    test('one period: both teams, the quarter named, the points of the line score', async () => {
        const game = gameOf('nba'), splits = await read('nba'), html = await page('nba', { rows: splits, asked: 2 });
        expect(html).toContain('aria-label="ORL player box score, 2nd Quarter"');
        expect(html).toContain('id="box-splits-note"');
        for (const side of ['away', 'home'] as const) {
            const t = table(html, `box-${side}-split`);
            const lines = boxSplitView(splits, players(game), 2, nbaClock)!.lines![side];
            expect(t.match(/<tr/g)).toHaveLength(1 + lines.length);
            expect(lines.reduce((s, r) => s + r.points, 0)).toBe(game[side].linescores[1]);
        }
        expect(html.split('id="box-splits"')[1].split('id="box-splits-note"')[0]).not.toMatch(/NaN|undefined|null/);
    });
    test("garbage time out says how much; men's college names its halves and overtime and offers no garbage time", async () => {
        const nba = await page('nba', { rows: await read('nba'), asked: 'out' });
        expect(nba).toContain('3.9 minutes of garbage time left out.');
        const mbb = await page('mbb', { rows: await read('mbb'), asked: 3 });
        const select = mbb.split('id="box-splits"')[1].split('</div>')[0];
        expect(select).toMatch(/1st Half[\s\S]*2nd Half[\s\S]*(OT|Overtime)/);
        expect(select).not.toContain('garbage');
        expect(mbb).toContain('id="box-home-split"');
    });
    test('a failed read says so above the whole-game box', async () => {
        const html = await page('nba', { rows: null, asked: 2 });
        expect(html).toContain('id="box-splits-unavailable"');
        expect(html).not.toContain('id="box-home-split"');
    });
});
