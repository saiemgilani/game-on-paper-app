// ACC-2026-0531: the shot charts' shared controls ('bball-shot-views') on real files: Brooklyn's 2025-26 regular season of
// shots and garbage-time possessions with the season's team ranks (fixtures/nba/shot_views_nets_2026.json.gz, the producer's
// release files) and the league's hexes. The possessions carry their own attempts and makes, so the shots the clock
// match puts in them have an oracle.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { leagueContextFromRows } from '../src/nba/adapters';
import { binsVsLeague, hexbinShots, leagueHexes, leagueSquares, shootingLine } from '../src/nba/data/aggregate';
import { buildDashboard } from '../src/nba/dashboard';
import {
    BIN_SIZES, buildShotView, DEFAULT_VIEW, filterViewShots, garbageMatcher, isoClockSeconds, opponentRanks, packLeague, packShots, parseShotView, rankBands, rankOptions,
    seasonContext, shotFilter, unpackLeague, unpackShots, withShotView, type ShotViewState, type ViewShot,
} from '../src/nba/shotViews';
import { FLAGS } from '../src/utils/features';
import { garbageWindows, hasGarbageFlag } from '../src/utils/garbageTime';

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const json = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString());
const fx = gz('nba/shot_views_nets_2026.json.gz');
const NETS = 1610612751;
const rows = fx.shots.map((r: any[]) => Object.fromEntries(fx.columns.map((c: string, i: number) => [c, r[i]])));
const strength = fx.ranks as any[];
const oracle = json('nba/league_context.json');
const ctxRows = oracle.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 }));
const opponents = fx.opponents.map(([game_id, opponent_id]: [string, number]) => ({ game_id, opponent_id }));

const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: sdv.rows, retrieveRows: (_l: string, table: string, q: unknown) => sdv.rows(null, table, q) }));
import { retrieveGarbageWindows, retrieveRankRows, retrieveTeamOpponents } from '../src/resources/shotViews';
import { retrievePlayerShots, retrieveTeamShots } from '../src/resources/nbaShots';
import { readShotViews } from '../src/routes/basketball/shotViews';

const shots: ViewShot[] = rows.map((r: any) => ({ game_id: r.game_id, x_legacy: r.x_legacy, y_legacy: r.y_legacy, shot_distance: r.shot_distance, shot_value: r.shot_value, shot_result: r.shot_result }));
const state = (s: Partial<ShotViewState> = {}): ShotViewState => ({ ...DEFAULT_VIEW, ...s });
const fake = (search = '') => ({ url: new URL(`https://gameonpaper.com/nba/team/${NETS}${search}`), locals: {} }) as any;
const table = (over: Record<string, () => unknown> = {}) => sdv.rows.mockImplementation(async (_s: unknown, t: string) =>
    (over[t] ?? ({ team_strength: () => strength, possessions: () => fx.garbage } as Record<string, () => unknown>)[t])());
beforeEach(() => { sdv.rows.mockReset(); });

test("'bball-shot-views' is a preview flag", () => { expect(FLAGS['bball-shot-views']).toBe('preview'); });

describe('garbage time', () => {
    test('the clock text', () => {
        expect(isoClockSeconds('PT04M32.00S')).toBe(272);
        expect(isoClockSeconds('PT00M00.40S')).toBe(0.4);
        for (const bad of [null, undefined, '', '4:32']) expect(isoClockSeconds(bad)).toBeNull();
    });
    test("the shots placed in garbage-time possessions are the possessions' own attempts and makes, game by game", () => {
        const inGarbage = garbageMatcher(fx.garbage);
        const flagged = rows.filter((r: any) => inGarbage(r.game_id, r.period, isoClockSeconds(r.clock)));
        const sum = (k: 'fga' | 'fgm', g?: string) => fx.garbage.filter((w: any) => !g || w.game_id === g).reduce((n: number, w: any) => n + w[k], 0);
        expect([flagged.length, flagged.filter((r: any) => r.shot_result === 'Made').length]).toEqual([sum('fga'), sum('fgm')]);
        expect(flagged.length).toBe(345);
        for (const g of new Set<string>(fx.garbage.map((w: any) => w.game_id))) expect(flagged.filter((r: any) => r.game_id === g).length, g).toBe(sum('fga', g));
    });
    test("a game's log as each side's windows: every flagged possession once, none without the flag", () => {
        for (const [name, league, regulation, minutes] of [['garbage-time-nba-0022300718', 'nba', 4, 12], ['garbage-time-wbb-401824983', 'wbb', 4, 10]] as const) {
            const { possessions: log, teams: { home, away } } = gz(`${name}.json.gz`) as { possessions: any[]; teams: { home: number; away: number } };
            expect(hasGarbageFlag(log), name).toBe(true);
            const w = garbageWindows({ teams: { home, away }, rows: log, splits: [] }, league, regulation, minutes)!;
            const flagged = log.filter((r) => [true, 1, '1', 'True', 'true'].includes(r.is_garbage_time));
            for (const [side, id] of [['home', home], ['away', away]] as const) {
                const his = flagged.filter((r) => Number(r.offense_team_id ?? r.poss_team_espn_team_id) === id).map((r) => Number(r.period)).sort();
                expect(his.length, `${name} ${side}`).toBeGreaterThan(0);
                expect(w[side].map((x) => x.period).sort(), `${name} ${side}`).toEqual(his);
            }
            expect(w.home.length + w.away.length, name).toBe(flagged.length);
            for (const x of [...w.home, ...w.away]) expect(x.from).toBeGreaterThanOrEqual(x.to);
            expect(garbageWindows({ teams: { home, away }, rows: log.map(({ is_garbage_time: _, ...r }) => r), splits: [] }, league, regulation, minutes)).toBeNull();
        }
    });
});

describe('opponent rank', () => {
    const ranks = opponentRanks(strength, opponents)!;
    test('every game has its opponent and the published ranks', () => {
        expect(Object.keys(ranks.byGame)).toHaveLength(82);
        expect(ranks.teams).toBe(30);
        expect(Object.keys(ranks.byTeam)).toHaveLength(29);
        for (const [id, [net, off, def]] of Object.entries(ranks.byTeam)) {
            const r = strength.find((t) => String(t.team_id) === id);
            expect([net, off, def]).toEqual([r.adj_net_rtg_rank, r.adj_off_rtg_rank, r.adj_def_rtg_rank]);
        }
    });
    test('the bands split the season with no shot lost or counted twice', () => {
        for (const board of ['net', 'off', 'def']) {
            const parts = rankBands(30).map(([a, b]) => filterViewShots(shots, state({ opp: `${board}-${a}-${b}` }), ranks));
            expect(parts.reduce((n, p) => n + p.length, 0)).toBe(shots.length);
        }
        const top = new Set(strength.filter((t) => t.adj_def_rtg_rank <= 10).map((t) => String(t.team_id)));
        const games = new Set(opponents.filter((o: any) => top.has(String(o.opponent_id))).map((o: any) => o.game_id));
        expect(filterViewShots(shots, state({ opp: 'def-1-10' }), ranks).length).toBe(shots.filter((s) => games.has(s.game_id)).length);
    });
    test('bands by league size, and an unranked opponent is in none', () => {
        expect(rankBands(15)).toEqual([[1, 5], [6, 10], [11, 15]]);
        expect(rankBands(365)).toEqual([[1, 25], [1, 50], [1, 100], [101, 200], [201, 365]]);
        expect(rankOptions(30)[2].options[1]).toEqual({ value: 'def-11-20', label: 'Defense: 11 to 20' });
        const keep = shotFilter(state({ opp: 'net-1-365' }), { byTeam: { 1: [365, null, 3] } });
        expect([keep({}, '1'), keep({}, '2'), keep({}, undefined)]).toEqual([true, false, false]);
        expect(shotFilter(state({ opp: 'off-1-365' }), { byTeam: { 1: [365, null, 3] } })({}, '1')).toBe(false);
    });
    test('a season that ranks no opponent offers no menu', () => {
        expect(opponentRanks(strength.map((r) => ({ ...r, adj_net_rtg_rank: null })), opponents)).toBeNull();
        expect(opponentRanks(strength, [])).toBeNull();
    });
});

describe('the URL', () => {
    const setup = { opponents: { teams: 30 }, garbage: true };
    test('round trip, the defaults left out, other params kept', () => {
        const s = state({ view: 'hexes', size: 'large', vs: 'season', opp: 'def-1-10', garbage: 'out' });
        const u = withShotView(new URL('https://x.test/p?season=2026&shot_view=zones'), s);
        expect(u.search).toBe('?season=2026&shot_view=hexes&shot_size=large&shot_vs=season&shot_opp=def-1-10&shot_garbage=out');
        expect(parseShotView(u.searchParams, setup)).toEqual(s);
        expect(withShotView(u, DEFAULT_VIEW).search).toBe('?season=2026');
    });
    test('a value the page does not offer is the default', () => {
        const q = new URLSearchParams('shot_view=pie&shot_size=xl&shot_vs=me&shot_opp=def-1-10&shot_garbage=out');
        expect(parseShotView(q, { opponents: null, garbage: false })).toEqual(DEFAULT_VIEW);
        expect(parseShotView(new URLSearchParams('shot_opp=def-3-9'), setup).opp).toBe('');
        expect(parseShotView(new URLSearchParams('shot_view=constructor'), setup).view).toBe('squares');
    });
});

describe('the charts', () => {
    const league = leagueContextFromRows(ctxRows);
    test("squares at the charts' own size are today's dashboard", () => {
        expect(buildShotView(shots, state(), league)).toEqual(buildDashboard(shots, league));
    });
    test("the league's own 2.5 ft squares behind the small squares, those rebuilt from its hexes without them", () => {
        const squareRows = json('nba/league_context_squares_2026.json');
        const all = [...ctxRows, ...squareRows];
        const exact = leagueContextFromRows(all, true), rebuilt = leagueContextFromRows(all);
        // a flag-off page and a season without square rows carry none
        expect('squares' in rebuilt).toBe(false);
        expect('squares' in leagueContextFromRows(ctxRows, true)).toBe(false);
        const theirs = new Map<string, any>(squareRows.filter((r: any) => r.kind === 'square').map((r: any) => [`${r.key1 * 25},${r.key2 * 25}`, r]));
        const cells = buildShotView(shots, state(), exact).hex.squares, before = buildShotView(shots, state(), rebuilt).hex.squares;
        const busy = cells.filter((c) => theirs.get(`${c.x},${c.y}`).attempts >= 25);
        expect(busy.length).toBeGreaterThan(150);
        for (const c of busy) { const r = theirs.get(`${c.x},${c.y}`); expect(c.leagueFgPct, `${c.x},${c.y}`).toBe(r.makes / r.attempts); }
        // only the league's side moves, and only the small squares take it
        expect(cells.map(({ leagueFgPct: _, ...c }) => c)).toEqual(before.map(({ leagueFgPct: _, ...c }) => c));
        expect(cells).not.toEqual(before);
        for (const s of [{ size: 'medium' }, { view: 'hexes' }] as Partial<ShotViewState>[]) expect(buildShotView(shots, state(s), exact).hex).toEqual(buildShotView(shots, state(s), rebuilt).hex);
        // the island gets them packed: exactly the same squares, about a dozen characters each
        const packed = packLeague(exact);
        expect(unpackLeague(packed)).toEqual(exact);
        expect(packed.squares!.length / exact.squares!.length).toBeLessThan(14);
    });
    test('every bin size keeps every on-court shot, and the league keeps every attempt', () => {
        const drawn = (s: Partial<ShotViewState>) => buildShotView(shots, state(s), league).hex;
        const n = drawn({}).squares.reduce((a, c) => a + c.attempts, 0);
        const total = league.hexIndex.hexes.reduce((a, h) => a + h.attempts, 0);
        for (const view of ['squares', 'hexes'] as const) {
            for (const size of ['small', 'medium', 'large'] as const) {
                const h = drawn({ view, size });
                expect(h.squares.reduce((a, c) => a + c.attempts, 0), `${view} ${size}`).toBe(n);
                expect(h.hex === true).toBe(view === 'hexes');
                expect(h.side).toBe(view === 'hexes' ? BIN_SIZES[size].radius : BIN_SIZES[size].side);
                const theirs = view === 'hexes' ? leagueHexes(league.hexIndex, h.side) : leagueSquares(league.hexIndex, h.side);
                expect(theirs.reduce((a, c) => a + c.attempts, 0)).toBeCloseTo(total, 3);
            }
        }
        expect(leagueHexes(league.hexIndex, 15)).toBe(league.hexIndex.hexes);
    });
    test('against his own full season, the full season is even everywhere and a cut is measured from its exact cells', () => {
        const own = seasonContext(shots);
        for (const view of ['squares', 'hexes'] as const) for (const size of ['small', 'large'] as const) {
            for (const c of buildShotView(shots, state({ view, size }), own, undefined, null, shots).hex.squares) if (c.attempts >= 25) expect(c.fgPct! - c.leagueFgPct!).toBeCloseTo(0, 10);
        }
        const threes = shots.filter((s) => s.shot_value === 3);
        const cells = buildShotView(threes, state({ view: 'hexes', size: 'large' }), own, undefined, null, shots).hex.squares;
        expect(cells).toEqual(binsVsLeague(hexbinShots(threes, 37), own.hexIndex, 37, 25, hexbinShots(shots, 37)));
        expect(buildShotView(shots, state({ view: 'zones' }), own).hex.zones.paint).toEqual({ player: own.hexIndex.zones.paint, league: own.hexIndex.zones.paint });
    });
    test('density and makes and misses carry the shots', () => {
        const d = buildShotView(shots, state({ view: 'shots' }), league);
        expect(d.dots).toHaveLength(shots.length);
        expect(d.dots!.filter((x) => x.made)).toHaveLength(shootingLine(shots).makes);
        expect(buildShotView(shots, state(), league).dots).toBeUndefined();
    });
    test('packed: the season and the league come back exactly, in about five characters a shot', () => {
        const inGarbage = garbageMatcher(fx.garbage);
        const flagged = shots.map((s, i): ViewShot => (inGarbage(s.game_id, rows[i].period, isoClockSeconds(rows[i].clock)) ? { ...s, garbage: true } : s));
        const packed = packShots(flagged);
        const byGame = [...new Set(flagged.map((s) => s.game_id))].flatMap((g) => flagged.filter((s) => s.game_id === g));
        expect(unpackShots(packed)).toEqual(byGame);
        expect(packed.odd).toBeUndefined();
        expect(JSON.stringify(packed).length / shots.length).toBeLessThan(5.3);
        // the release's impossible 2001-02 coordinate, and a distance that is not the location's
        const strays: ViewShot[] = [{ ...shots[0], x_legacy: -16398 }, shots[1], { ...shots[2], shot_distance: 90 }];
        expect(unpackShots(packShots(strays))).toEqual(strays);
        expect(unpackShots(packShots([]))).toEqual([]);
        expect(unpackLeague(packLeague(league))).toEqual(league);
    });
});

describe('the reads', () => {
    test('the queries: ranks by season, opponents and garbage-time possessions by team, none of the last in college', async () => {
        sdv.rows.mockResolvedValue([]);
        await retrieveRankRows('mbb', 2026);
        await retrieveTeamOpponents('nba', 2026, NETS);
        await retrieveGarbageWindows('nba', 2026, NETS);
        await retrieveGarbageWindows('wnba', 2026, 1611661313, 'defense');
        expect(await retrieveGarbageWindows('mbb', 2026, 150)).toEqual([]);
        const window = 'game_id,period,start_seconds_remaining,end_seconds_remaining';
        expect(sdv.rows.mock.calls.map(([s, t, q]) => [s.schema, t, q])).toEqual([
            ['mbb', 'team_strength', { season: '2026', select: 'team_id,adj_net_rtg_rank,adj_off_rtg_rank,adj_def_rtg_rank', limit: '1000' }],
            ['nba_stats', 'shot_player_games', { season: '2026', team_id: String(NETS), select: 'game_id,opponent_id', limit: '5000' }],
            ['nba_stats', 'possessions', { season: '2026', offense_team_id: String(NETS), is_garbage_time: 'true', game_id__like: '002%', select: window, limit: '5000' }],
            ['wnba_stats', 'possessions', { season: '2026', defense_team_id: '1611661313', is_garbage_time: 'true', game_id__like: '102%', select: window, limit: '5000' }],
        ]);
        sdv.rows.mockResolvedValue(new Array(1000).fill({}));
        await expect(retrieveRankRows('nba', 2026)).rejects.toThrow(/cap/);
    });
    test("the shots read names the clock only when asked, and never in college", async () => {
        sdv.rows.mockResolvedValue([]);
        await retrieveTeamShots(2026, NETS, 'nba');
        await retrieveTeamShots(2026, NETS, 'nba', true);
        await retrievePlayerShots(2026, 1629008, 'wnba', true);
        await retrieveTeamShots(2026, 150, 'mbb', true);
        const lite = 'game_id,x_legacy,y_legacy,shot_distance,shot_value,shot_result';
        expect(sdv.rows.mock.calls.map(([, , q]) => q.select)).toEqual([lite, `${lite},period,clock,team_id`, `${lite},period,clock,team_id`, lite]);
    });
    test('the page step: flags the shots, offers both menus, reads the URL', async () => {
        table();
        const r = await readShotViews(fake('?shot_view=density&shot_garbage=out&shot_opp=net-1-10'), 'nba', 2026, rows, shots, [NETS], Promise.resolve(opponents));
        expect(r.failed).toBe(false);
        expect(r.setup.garbage).toBe(true);
        expect(r.setup.start).toEqual(state({ view: 'density', garbage: 'out', opp: 'net-1-10' }));
        expect(r.shots.filter((s) => s.garbage)).toHaveLength(345);
        expect(filterViewShots(r.shots, state({ garbage: 'out' }), r.setup.opponents)).toHaveLength(6933 - 345);
        expect(filterViewShots(r.shots, state({ garbage: 'only' }), r.setup.opponents)).toHaveLength(345);
    });
    test('a failed read costs its own menu and says so', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            table({ possessions: () => { throw new Error('down'); } });
            const a = await readShotViews(fake('?shot_garbage=out'), 'nba', 2026, rows, shots, [NETS], Promise.resolve(opponents));
            expect([a.failed, a.setup.garbage, a.setup.start.garbage, a.setup.opponents !== null]).toEqual([true, false, '', true]);
            table();
            const b = await readShotViews(fake(), 'nba', 2026, rows, shots, [NETS], Promise.reject(new Error('down')));
            expect([b.failed, b.setup.garbage, b.setup.opponents]).toEqual([true, true, null]);
        } finally { error.mockRestore(); }
    });
});
