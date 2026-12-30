/**
 * ACC-2026-0367: the NFL game page's player props panel ('nfl-props', preview; a Pro panel, features.ts NFL_PRO_FLAGS).
 * The real 401873094 page (CAR 38 at TB, 2026 wk 13, final) with a stubbed nfl.player_props read: the box adapter's counts
 * against the fixture's box score, and when the read runs (flag live and Pro or admin; never for CFB) and what a failed
 * read leaves (the page, no panel).
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import type { AnyPropStat, PropRow } from '../src/resources/playerProps';

const GAMES = {
    nfl: { id: 401873094, payload: gunzipSync(readFileSync(new URL('./fixtures/game-401873094-nfl.json.gz', import.meta.url))).toString() },
    cfb: { id: 401729745, payload: gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString() },
} as const;
type Lg = keyof typeof GAMES;

const read = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../src/resources/playerProps', async (orig) => ({
    ...(await orig<typeof import('../src/resources/playerProps')>()),
    retrieveNflPlayerProps: (...a: unknown[]) => read.fn(...a),
}));
vi.mock('../src/resources/gameStory', () => ({ retrieveGameStory: async () => null }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        for (const [lg, g] of Object.entries(GAMES)) {
            if (String(url).includes(`/${lg}/${g.id}/process`)) return new Response(g.payload, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        throw new Error(`unexpected fetch in test: ${url}`);
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

import { nflGameProps } from '../src/resources/sdv/footballChecks';
import { NFL_PROPS_OPTIONS, nflPropsBox, propsView } from '../src/utils/playerProps';
import { FLAGS } from '../src/utils/features';
import { PRO_VIEWER } from './helpers/viewers';

const TB = '27', CAR = '29';
const YOUNG = 4685720, HUBBARD = 4241416, MAYFIELD = 3052587, COKER = 4695883, BENCH = 9999999;
const row = (athlete_id: number, team_id: number, player_name: string, stat: AnyPropStat, line: number): PropRow =>
    ({ athlete_id, team_id, player_name, stat, line, n_books: 5, over_price: -110, under_price: -110, over_prob: 0.5 });
const ROWS: PropRow[] = [
    row(YOUNG, 29, 'Bryce Young', 'pass_yds', 215.5), row(YOUNG, 29, 'Bryce Young', 'pass_tds', 1.5),
    row(HUBBARD, 29, 'Chuba Hubbard', 'rush_yds', 60.5), row(COKER, 29, 'Jalen Coker', 'receptions', 3.5),
    row(COKER, 29, 'Jalen Coker', 'rec_yds', 45.5), row(MAYFIELD, 27, 'Baker Mayfield', 'pass_yds', 330.5),
    row(MAYFIELD, 27, 'Baker Mayfield', 'rush_yds', 9.5), row(BENCH, 27, 'Bench Player', 'rec_yds', 20.5),
];

test('the NFL reader rejects mismatched and truncated games before caching', () => {
    const check = nflGameProps(2026, String(GAMES.nfl.id), 300);
    const data = ROWS.map(prop => ({ ...prop, season: 2026, game_id: GAMES.nfl.id }));
    expect(check({ data, count: data.length, next: null })).toBe(true);
    expect(check({ data, next: 'more' })).toBe(false);
    expect(check({ data: Array(300).fill(data[0]) })).toBe(false);
    expect(check({ data: [{ ...data[0], game_id: GAMES.cfb.id }] })).toBe(false);
    expect(check({ data: [{ ...data[0], season: 2025 }] })).toBe(false);
    expect(check({ data: [{ ...data[0], line: 'N/A' }] })).toBe(false);
    for (const field of [{ player_name: null }, { team_id: -1 }, { over_prob: 1.1 }, { n_books: -1 }, { under_price: 'bad' }]) {
        expect(check({ data: [{ ...data[0], ...field }] })).toBe(false);
    }
    expect(check({ data: [{ ...data[0], line: null, athlete_id: null }] })).toBe(true);
});

let container: AstroContainer;
const games: Partial<Record<Lg, any>> = {};
const savedFlag = FLAGS['nfl-props'];
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    for (const lg of Object.keys(GAMES) as Lg[]) games[lg] = await retrieveProcessedGame(GAMES[lg].id, 30, lg);
}, 60_000);
afterEach(() => { read.fn.mockReset(); FLAGS['nfl-props'] = savedFlag; });

const render = async (lg: Lg, locals: Record<string, unknown>) => {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, {
        props: { id: GAMES[lg].id, game: structuredClone(games[lg]), league: lg },
        locals: { league: lg, ...locals } as any,
        request: new Request(`https://gameonpaper.com${lg === 'nfl' ? '/nfl' : ''}/game/${GAMES[lg].id}`),
    });
};

describe('the NFL props view', () => {
    test('live yards can fall back below a line while cumulative counts still show overs', async () => {
        const game = games.nfl;
        const etienne = 4685350;
        const carries = game.plays.filter((p: any) => Number(p.rusher_player_id) === etienne);
        expect(carries.map((p: any) => p.statYardage)).toEqual([1, -4]);
        const lines = [...ROWS, row(etienne, 29, 'Trevor Etienne', 'rush_yds', 0.5)];
        const view = propsView(lines, nflPropsBox(game, TB, CAR, false), NFL_PROPS_OPTIONS)!;
        const young = view.away.find(p => p.athleteId === YOUNG)!;
        expect(young.cells.pass_yds).toMatchObject({ actual: 304, result: null });
        expect(young.cells.pass_tds?.result).toBe('over');
        expect(view.away.find(p => p.athleteId === COKER)?.cells.rec_yds).toMatchObject({ actual: 162, result: null });
        expect(view.away.find(p => p.athleteId === HUBBARD)?.cells.rush_yds).toMatchObject({ actual: 198, result: null });
        const final = propsView(lines, nflPropsBox(game, TB, CAR, true), NFL_PROPS_OPTIONS)!;
        expect(final.away.find(p => p.athleteId === etienne)?.cells.rush_yds).toMatchObject({ actual: -3, result: 'under' });
        const { default: Panel } = await import('../src/components/nba/game/NbaPlayerProps.astro');
        const html = await container.renderToString(Panel, { props: { view, game: nflPropsBox(game, TB, CAR, false), stats: NFL_PROPS_OPTIONS.stats } });
        expect(html).toContain('Yardage can decrease');
        expect(html).not.toContain('aria-valuenow="-3"');
        expect(html).not.toContain('aria-valuenow="304"');
    });
    test('an ambiguous same-team name never awards the box to the last ID in the plays', () => {
        const g = games.nfl;
        const pass = g.plays.find((p: any) => Number(p.passer_player_id) === YOUNG);
        const conflict = { ...pass, passer_player_id: HUBBARD };
        for (const plays of [[conflict, ...g.plays], [...g.plays, conflict]]) {
            const box = nflPropsBox({ ...g, plays }, TB, CAR, true);
            expect(box.away.players.find(p => p.athlete_id === YOUNG)).toBeUndefined();
            const lines = [...ROWS, row(HUBBARD, 29, 'Chuba Hubbard', 'pass_yds', 0.5),
                row(HUBBARD, 29, 'Chuba Hubbard', 'pass_tds', 0.5)];
            const cells = propsView(lines, box, NFL_PROPS_OPTIONS)!.away.find(p => p.athleteId === HUBBARD)!.cells;
            expect(cells.rush_yds).toMatchObject({ actual: 198, result: 'over' });
            expect(cells.pass_yds).toMatchObject({ actual: null, result: null });
            expect(cells.pass_tds).toMatchObject({ actual: null, result: null });
            expect(box.home.players.find(p => p.athlete_id === MAYFIELD)?.stats.pass_yds).toBe(322);
        }
    });
    test('a missing count in a published passing row stays unresolved while other stats remain usable', () => {
        const g = structuredClone(games.nfl);
        g.advBoxScore.pass.find((p: any) => Number(p.pos_team) === Number(CAR)).Yds = null;
        const box = nflPropsBox(g, TB, CAR, true);
        const cells = propsView(ROWS, box, NFL_PROPS_OPTIONS)!.away.find(p => p.athleteId === YOUNG)!.cells;
        expect(cells.pass_yds).toMatchObject({ actual: null, result: null });
        expect(cells.pass_tds).toMatchObject({ actual: 2, result: 'over' });
    });
    test('counts from the page box score, by ESPN athlete id; no row is no count, never a void', () => {
        const g = games.nfl;
        const view = propsView(ROWS, nflPropsBox(g, TB, CAR, true), NFL_PROPS_OPTIONS)!;
        expect(view.final).toBe(true);
        expect(view.stats).toEqual(['pass_yds', 'pass_tds', 'rush_yds', 'receptions', 'rec_yds']);
        const cell = (side: 'home' | 'away', id: number, stat: AnyPropStat) => view[side].find((p) => p.athleteId === id)?.cells[stat];
        expect(cell('away', YOUNG, 'pass_yds')).toMatchObject({ actual: 304, result: 'over' });
        expect(cell('away', YOUNG, 'pass_tds')).toMatchObject({ actual: 2, result: 'over' });
        expect(cell('away', HUBBARD, 'rush_yds')).toMatchObject({ actual: 198, result: 'over' });
        expect(cell('away', COKER, 'receptions')).toMatchObject({ actual: 6, result: 'over' });
        expect(cell('away', COKER, 'rec_yds')).toMatchObject({ actual: 162, result: 'over' });
        expect(cell('home', MAYFIELD, 'pass_yds')).toMatchObject({ actual: 322, result: 'under' });
        expect(cell('home', MAYFIELD, 'rush_yds')).toMatchObject({ actual: 20, result: 'over' });
        // no box row: the line with no count or result, not a DNP, and nothing voided
        const bench = view.home.find((p) => p.athleteId === BENCH)!;
        expect(bench.dnp).toBe(false);
        expect(bench.cells['rec_yds']).toMatchObject({ actual: null, result: null });
        expect(view.voided).toEqual([]);
    });
    test.each([-1, 1.5, false, ' '])('invalid touchdown total %j leaves the yardage intact', value => {
        const game = structuredClone(games.nfl);
        game.advBoxScore.pass.find((r: any) => Number(r.pos_team) === Number(CAR)).Pass_TD = value;
        const stats = nflPropsBox(game, TB, CAR, true).away.players.find(p => p.athlete_id === YOUNG)?.stats;
        expect(stats).toMatchObject({ pass_tds: null, pass_yds: 304 });
    });
    test('more touchdowns than completions cannot settle an over', () => {
        const game = structuredClone(games.nfl);
        const row = game.advBoxScore.pass.find((r: any) => Number(r.pos_team) === Number(CAR));
        row.Pass_TD = row.Comp + 1;
        const cells = propsView(ROWS, nflPropsBox(game, TB, CAR, true), NFL_PROPS_OPTIONS)!.away.find(p => p.athleteId === YOUNG)!.cells;
        expect(cells.pass_tds).toMatchObject({ actual: null, result: null });
        expect(cells.pass_yds).toMatchObject({ actual: 304, result: 'over' });
    });

    test('a duplicated passing row cannot double a result or suppress a different team', () => {
        const game = structuredClone(games.nfl);
        const pass = game.advBoxScore.pass;
        pass.push(pass.find((r: any) => Number(r.pos_team) === Number(CAR)));
        const box = nflPropsBox(game, TB, CAR, true);
        expect(box.away.players.find(p => p.athlete_id === YOUNG)?.stats.pass_yds).toBeNull();
        expect(box.home.players.find(p => p.athlete_id === MAYFIELD)?.stats.pass_yds).toBe(322);
    });
    test.each([{ receiver: undefined }, { receiver: {} }, { receiver: [null] },
        { receiver: [{ pos_team: CAR }] }, { receiver: [{ pos_team: CAR, receiver_player_name: 'Jalen Coker' }] },
    ])('unusable receiving data (%j) leaves passing intact', ({ receiver }) => {
        const game = structuredClone(games.nfl);
        game.advBoxScore.receiver = receiver;
        const box = nflPropsBox(game, TB, CAR, true);
        const young = box.away.players.find(p => p.athlete_id === YOUNG)!;
        expect(NFL_PROPS_OPTIONS.actual!(young, 'rec_yds')).toBeNull();
        expect(NFL_PROPS_OPTIONS.actual!(young, 'receptions')).toBeNull();
        expect(NFL_PROPS_OPTIONS.actual!(young, 'pass_yds')).toBe(304);
    });
    test('a missing rusher with a recorded carry cannot settle under from the passing row', () => {
        const game = structuredClone(games.nfl);
        game.advBoxScore.rush = game.advBoxScore.rush.filter((r: any) => r.rusher_player_name !== 'Baker Mayfield');
        const box = nflPropsBox(game, TB, CAR, true);
        const cells = propsView(ROWS, box, NFL_PROPS_OPTIONS)!.home.find(p => p.athleteId === MAYFIELD)!.cells;
        expect(cells.rush_yds).toMatchObject({ actual: null, result: null });
        expect(cells.pass_yds).toMatchObject({ actual: 322, result: 'under' });
    });
    test('a carry named in the plays without its ID still blocks a false zero', () => {
        const game = structuredClone(games.nfl);
        const rush = game.advBoxScore.rush.find((r: any) => r.rusher_player_name === 'Baker Mayfield');
        const carries = game.plays.filter((p: any) => p.rusher_player_name === rush.rusher_player_name);
        expect(carries).toHaveLength(2);
        for (const play of carries) play.rusher_player_id = null;
        game.advBoxScore.rush = game.advBoxScore.rush.filter((r: unknown) => r !== rush);
        for (const plays of [game.plays, [...game.plays].reverse()]) {
            const box = nflPropsBox({ ...game, plays }, TB, CAR, true);
            const qb = box.home.players.find(p => p.athlete_id === MAYFIELD)!;
            expect(NFL_PROPS_OPTIONS.actual!(qb, 'rush_yds')).toBeNull();
            expect(NFL_PROPS_OPTIONS.actual!(qb, 'pass_yds')).toBe(322);
            expect(box.away.players.find(p => p.athlete_id === HUBBARD)?.stats.rush_yds).toBe(198);
        }
    });
    test.each(['B.Mayfield', null])('an unlinked box name (%j) cannot establish a zero in another role', alias => {
        const game = structuredClone(games.nfl);
        // The legacy 401772944 feed uses abbreviated names without role
        // IDs. Reproduce one lost link while keeping the other rushers.
        const rush = game.advBoxScore.rush.find((r: any) => r.rusher_player_name === 'Baker Mayfield');
        rush.rusher_player_name = alias;
        for (const p of game.plays) {
            if (p.rusher_player_name !== 'Baker Mayfield') continue;
            p.rusher_player_name = rush.rusher_player_name;
            p.rusher_player_id = null;
        }
        const box = nflPropsBox(game, TB, CAR, true);
        const qb = box.home.players.find(p => p.athlete_id === MAYFIELD)!;
        expect(qb.stats.pass_yds).toBe(322);
        expect(NFL_PROPS_OPTIONS.actual!(qb, 'rush_yds')).toBeNull();
        expect(box.home.players.find(p => p.name === 'Bucky Irving')!.stats.rush_yds).toBe(144);
        expect(NFL_PROPS_OPTIONS.actual!(box.away.players.find(p => p.athlete_id === YOUNG)!, 'rush_yds')).toBe(0);
    });

    test('older NFL capture cannot be graded from a disconnected summary box', () => {
        const old = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/game-401772944-nfl.json.gz', import.meta.url))).toString());
        const { pass, rush, receiver } = old.advBoxScore;
        expect([...pass, ...rush, ...receiver].every(r => r.Yds === 0)).toBe(true);
        expect(old.plays.some((p: any) => p.passer_player_id || p.rusher_player_id || p.receiver_player_id)).toBe(false);
        const passing = old.boxscore.players.map((p: any) => p.statistics.find((s: any) => s.name === 'passing'));
        expect(passing.map((s: any) => s.athletes[0].stats[s.labels.indexOf('YDS')])).toEqual(['143', '150']);
        const box = nflPropsBox(old, 7, 13, true);
        expect([...box.home.players, ...box.away.players]).toHaveLength(0);
        // Restoring an ID does not repair the 51 collapsed yardage rows.
        const play = old.plays.find((p: any) => p.passer_player_name === '(Shotgun) G.Smith');
        play.passer_player_id = passing[0].athletes[0].athlete.id;
        const repaired = nflPropsBox(old, 7, 13, true);
        expect(repaired.away.players).toHaveLength(0);
        // An omitted rushing table or a missing yardage cell is no evidence of recovery.
        for (const rush of [undefined, [], old.advBoxScore.rush.map((r: object) => ({ ...r, Yds: null }))]) {
            const partial = { ...old, advBoxScore: { ...old.advBoxScore, rush } };
            expect(nflPropsBox(partial, 7, 13, true).away.players).toHaveLength(0);
        }
    });

    test('zero-yard rows do not erase published receptions when other yardage is missing', () => {
        const game = structuredClone(games.nfl);
        const receiver = game.advBoxScore.receiver;
        for (const row of receiver) if (row.Yds !== 0) row.Yds = null;
        game.advBoxScore = { receiver };
        const view = propsView(ROWS, nflPropsBox(game, TB, CAR, true), NFL_PROPS_OPTIONS)!;
        const cells = view.away.find(p => p.athleteId === COKER)!.cells;
        expect(cells.receptions).toMatchObject({ actual: 6, result: 'over' });
        expect(cells.rec_yds).toMatchObject({ actual: null, result: null });
    });

    test('one-sided receiving coverage cannot establish a zero for the other team', () => {
        const game = structuredClone(games.nfl);
        game.advBoxScore.receiver = game.advBoxScore.receiver.filter((r: any) => Number(r.pos_team) === Number(TB));
        const box = nflPropsBox(game, TB, CAR, true);
        const young = box.away.players.find(p => p.athlete_id === YOUNG)!;
        expect(NFL_PROPS_OPTIONS.actual!(young, 'rec_yds')).toBeNull();
        expect(NFL_PROPS_OPTIONS.actual!(young, 'receptions')).toBeNull();
        expect(NFL_PROPS_OPTIONS.actual!(young, 'pass_yds')).toBe(304);
    });
    test('a published reception count cannot establish missing receiving yardage', () => {
        const game = structuredClone(games.nfl);
        for (const r of game.advBoxScore.receiver) if (Number(r.pos_team) === Number(CAR)) r.Yds = null;
        const box = nflPropsBox(game, TB, CAR, true);
        const young = box.away.players.find(p => p.athlete_id === YOUNG)!;
        expect(NFL_PROPS_OPTIONS.actual!(young, 'rec_yds')).toBeNull();
        expect(NFL_PROPS_OPTIONS.actual!(young, 'receptions')).toBe(0);
    });
    test('a player with a row counts 0 for a stat they have none for', () => {
        const box = nflPropsBox(games.nfl, TB, CAR, true);
        const young = box.away.players.find((p) => p.athlete_id === YOUNG)!;
        expect(NFL_PROPS_OPTIONS.actual!(young, 'rec_yds')).toBe(0);
    });
});

describe("the NFL game page's props panel", () => {
    const PRO = { preview: true, pro: PRO_VIEWER };
    test('flag off: no read, no panel, even for Pro', async () => {
        FLAGS['nfl-props'] = 'off';
        const html = await render('nfl', PRO);
        expect(read.fn).not.toHaveBeenCalled();
        expect(html).not.toContain('data-flag="nfl-props"');
    }, 60_000);
    test('preview without Pro: no read, no panel', async () => {
        const html = await render('nfl', { preview: true });
        expect(read.fn).not.toHaveBeenCalled();
        expect(html).not.toContain('data-flag="nfl-props"');
    }, 60_000);
    test.each([['Pro', PRO], ['a signed-in admin', { preview: true, adminAuthed: true }]])('%s: the read with the ESPN season and game id, and the panel', async (_who, locals) => {
        read.fn.mockResolvedValue(ROWS);
        const html = await render('nfl', locals);
        expect(read.fn).toHaveBeenCalledWith(2026, '401873094');
        expect(html).toContain('data-flag="nfl-props"');
        expect(html).toContain('Bryce Young');
        expect(html).toContain('No count');
        expect(html).toContain('Pass yds');
    }, 60_000);
    test('a failed read (the table is not loaded: 404) drops the panel and keeps the page', async () => {
        read.fn.mockRejectedValue(new Error('SDV request failed: 404 player_props'));
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const html = await render('nfl', PRO);
        expect(read.fn).toHaveBeenCalledTimes(1);
        expect(html).not.toContain('data-flag="nfl-props"');
        expect(html).toContain('id="player-stats"');
        expect(err.mock.calls.filter((c) => String(c[0]).includes('nfl player props'))).toHaveLength(1);
        expect(JSON.stringify(err.mock.calls)).not.toContain('SDV request failed: 404 player_props');
        err.mockRestore();
    }, 60_000);
    test('a Data API failure is logged by requestSDV alone: the page adds no second line', async () => {
        const { SDVRequestError } = await import('../src/resources/sdv');
        read.fn.mockRejectedValue(new SDVRequestError(404, 'player_props?season=2026', 'not found'));
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const html = await render('nfl', PRO);
        expect(html).not.toContain('data-flag="nfl-props"');
        expect(err.mock.calls.filter((c) => String(c[0]).includes('nfl player props'))).toEqual([]);
        err.mockRestore();
    }, 60_000);
    test('no matched line: no panel', async () => {
        read.fn.mockResolvedValue([]);
        expect(await render('nfl', PRO)).not.toContain('data-flag="nfl-props"');
    }, 60_000);
    test('a CFB game page never reads', async () => {
        await render('cfb', PRO);
        expect(read.fn).not.toHaveBeenCalled();
    }, 60_000);
});
