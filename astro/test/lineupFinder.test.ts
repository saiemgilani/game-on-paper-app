// The lineup finder ('bball-lineup-finder', ACC-2026-0463) on Boston's and Duke's real 2025-26 lineups (fixtures/README.md: lineup-finder.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const fixture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const F = fixture('lineup-finder.json.gz');
// the same team in sportsdataverse-py's on/off table: each player's days with it, and the team's totals without them
// every four, three and two-man unit of the same two teams in sportsdataverse-py's lineup seasons
const SIZES = fixture('lineup-sizes-2026.json.gz');
const SPANS = JSON.parse(readFileSync(new URL('./fixtures/lineup-finder-spans.json', import.meta.url)).toString());
// the same two teams' possessions, and sportsdataverse-py's own situational splits of them
const LOG = fixture('lineup-finder-log.json.gz');
const asRows = (t: { cols: string[]; rows: unknown[][] }) => t.rows.map((r) => Object.fromEntries(t.cols.map((c, i) => [c, r[i]])));
const MBB_STRENGTH = fixture('conferences-mbb-2026.json.gz').team_strength;
const sdv = vi.hoisted(() => ({ rows: vi.fn(), season: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.season(...a) }));
import { retrieveFinder, retrieveSpans } from '../src/resources/lineupFinder';
import { finderBoard, FIVES_SHOWN, gamesLeft, groupsOf, NO_FILTERS, parseFinderFilters, parsePicks, together, type FinderFilters } from '../src/utils/lineupFinder';
import { retrieveTeamLog } from '../src/resources/lineupFinder';
import { regulationFor } from '../src/basketball/config';
import { LOG_KEYS, NO_LOG_FILTERS, opponentRates, parseLogFilters, rowsFromLog, teamPossessions, type LogFilters } from '../src/utils/lineupFinderLog';
import { courtFor } from '../src/basketball/config';
import { GRID_POSS, pairGrid, shortNames } from '../src/utils/lineupFinder';
import { teammateShots, type TeammateShot } from '../src/utils/teammateShots';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';
import { finderGroupHref, groupOfFilters, groupText, groupWith, readGroup, shotGroupHref, tapPlayer } from '../src/utils/lineupGroup';
import LineupShotChart from '../src/components/nba/LineupShotChart.astro';

const BOS = 1610612738;
beforeEach(() => {
    sdv.season.mockReset().mockResolvedValue(F.nba.players);
    sdv.rows.mockReset().mockImplementation(async ({ namespace: league }: { namespace: string }, table: string, query: Record<string, string>) => {
        if (table === 'possessions') return asRows(query.offense_team_id ? LOG.nba.offense : LOG.nba.defense);
        if (table === 'player_on_off') return SPANS;
        if (table === 'shot_lineups') return asRows(LOG.nba.shots);
        if (table === 'ncaa_possessions') return asRows(query.home_espn_team_id ? LOG.mbb.home : LOG.mbb.away);
        if (league === 'nba') return ({ game_lineups_used: F.nba.rows, team_strength: F.nba.strength, shot_player_games: F.nba.games } as any)[table];
        return ({ game_lineups_used: F.mbb.rows, team_strength: MBB_STRENGTH, ncaa_player_box: F.mbb.box } as any)[table];
    });
});
const read = () => retrieveFinder('nba', 2026, BOS);
const all = (over: Partial<FinderFilters> = {}): FinderFilters => ({ ...NO_FILTERS, ...over });

describe('the grid of pairs', () => {
    test('a pair is the producer\'s own two-man line, both ways round, and a player with himself is his time on the floor', async () => {
        const { rows, games, opponents } = await read(), left = gamesLeft(rows, games, opponents, all());
        const twos = F.nba.units.filter((u: any) => u.n_players === 2);
        expect(twos.length).toBeGreaterThan(5);
        for (const u of twos) {
            const [a, b] = u.lineup_id.split('-'), grid = pairGrid(rows, [a, b], left, opponents);
            expect(grid[0][1].line.net!, u.lineup_id).toBeCloseTo(u.net_rtg, 6);
            expect(grid[1][0].line).toEqual(grid[0][1].line);
            const alone = finderBoard(rows, [a], left, opponents, null).combos[0];
            expect(grid[0][0].line).toMatchObject({ poss: alone.poss, net: alone.net });
        }
    });
    test('colors rank the pairs that played enough, best 100 and worst 0', async () => {
        const { rows, games, opponents } = await read(), left = gamesLeft(rows, games, opponents, all());
        const ids = ['1627759', '1628401', '1628369', '1630202', '1628436', '1630573'];
        const pairs = pairGrid(rows, ids, left, opponents).flatMap((r, i) => r.filter((_, j) => j > i));
        const judged = pairs.filter((c) => c.place !== null).sort((a, b) => a.line.net! - b.line.net!);
        expect(judged.length).toBeGreaterThan(5);
        expect([judged[0].place, judged.at(-1)!.place]).toEqual([0, 100]);
        for (const c of pairs) expect(c.place === null).toBe(c.line.poss + c.line.oppPoss < GRID_POSS);
    });
});

describe('a teammate and the shots', () => {
    const shots = asRows(LOG.nba.shots) as unknown as TeammateShot[];
    test('every line is the count made straight from the shot and possession files', async () => {
        const { rows, games, opponents } = await read(), left = gamesLeft(rows, games, opponents, all());
        for (const ids of [['1628369', '1627759'], ['1627759', '1628401']]) {
            const board = finderBoard(rows, ids, left, opponents, null);
            const { lines, unplaced } = teammateShots(shots, board, ids, left, 2026, courtFor('nba', 2026))!;
            expect(unplaced).toBe(0);
            expect(lines).toHaveLength(4);
            for (const l of lines) {
                const o = LOG.nba.shotOracle[`${l.shooter}-${l.mate}`][l.on ? 'on' : 'off'];
                expect(l.fga).toBe(o.fga);
                expect(l.efg!).toBeCloseTo((o.fgm + 0.5 * o.fg3m) / o.fga, 9);
                expect(l.shares![0]).toBeCloseTo(o.rim / o.fga, 9);
                expect(l.shares![3]).toBeCloseTo(o.corner / o.fga, 9);
                expect(l.shares![3] + l.shares![4]).toBeCloseTo(o.fg3a / o.fga, 9);
                expect(l.shares!.reduce((t, v) => t + v, 0)).toBeCloseTo(1, 9);
            }
            // both together, and each without the other, are three different sets of possessions
            expect(lines[0].poss).toBe(lines[2].poss);
            expect(lines[1].poss + lines[0].poss).toBe(finderBoard(rows, [ids[0]], left, opponents, null).combos[0].poss);
        }
    });
    test('the game filters hold, and only two players have the table', async () => {
        const { rows, games, opponents } = await read(), won = gamesLeft(rows, games, opponents, all({ result: 'won' }));
        const ids = ['1627759', '1628401'], court = courtFor('nba', 2026);
        const board = finderBoard(rows, ids, won, opponents, null), { total } = teammateShots(shots, board, ids, won, 2026, court)!;
        expect(total).toBeGreaterThan(0);
        expect(total).toBe(shots.filter((s) => won.has(s.game_id) && ids.includes(String(s.shooter_id)) && [s.off_player_1, s.off_player_2, s.off_player_3, s.off_player_4, s.off_player_5].includes(s.shooter_id)).length);
        expect(teammateShots(shots, board, ids.slice(0, 1), won, 2026, court)).toBeNull();
    });
    test('through 2010 a shot at the hoop\'s exact centre is counted and not placed', async () => {
        const { rows, games, opponents } = await read(), left = gamesLeft(rows, games, opponents, all()), ids = ['1627759', '1628401'];
        const parked = shots.map((s, i) => (i % 4 ? s : { ...s, x_legacy: 0, y_legacy: 0 })), board = finderBoard(rows, ids, left, opponents, null);
        const then = teammateShots(parked, board, ids, left, 2009, courtFor('nba', 2009))!, now = teammateShots(parked, board, ids, left, 2026, courtFor('nba', 2026))!;
        expect(then.unplaced).toBeGreaterThan(400);
        expect(now.unplaced).toBe(0);
        expect(then.lines.map((l) => l.fga)).toEqual(now.lines.map((l) => l.fga));
        expect(then.lines[0].shares![0]).toBeLessThan(now.lines[0].shares![0]);
    });
    test('a shot with one of the five unknown is on neither side', async () => {
        const { rows, games, opponents } = await read(), left = gamesLeft(rows, games, opponents, all()), ids = ['1627759', '1628401'], court = courtFor('nba', 2026);
        const board = finderBoard(rows, ids, left, opponents, null), slots = ['off_player_1', 'off_player_2', 'off_player_3', 'off_player_4', 'off_player_5'] as const;
        // the real shots, with the teammate's place lost on every one the two were on the floor for
        const lost = shots.map((s) => (s.shooter_id === 1627759 ? { ...s, ...Object.fromEntries(slots.filter((k) => s[k] === 1628401).map((k) => [k, null])) } : s));
        const whole = teammateShots(shots, board, ids, left, 2026, court)!, holed = teammateShots(lost, board, ids, left, 2026, court)!;
        expect(whole.lines[0].fga).toBeGreaterThan(0);
        expect(holed.lines.slice(0, 2).map((l) => l.fga)).toEqual([0, whole.lines[1].fga]);
        expect(holed.lines.slice(2)).toEqual(whole.lines.slice(2));
    });
});

describe('the sums', () => {
    test('a pair with both on, and a five, are the producer\'s own season lines', async () => {
        const { rows, games, opponents } = await read();
        const left = gamesLeft(rows, games, opponents, all());
        expect(left.size).toBe(82);
        for (const u of F.nba.units) {
            const board = finderBoard(rows, u.lineup_id.split('-'), left, opponents, null);
            const on = board.combos[0];
            expect(on.key).toBe('1'.repeat(u.n_players));
            expect([on.poss, on.oppPoss, on.pts, on.oppPts], u.lineup_id).toEqual([u.poss, u.opp_poss, u.pts, u.opp_pts]);
            expect(on.minutes).toBeCloseTo(u.minutes, 3);
            expect(on.net!).toBeCloseTo(u.net_rtg, 6);
        }
    });
    test('the combinations split the team\'s season: every possession is in exactly one', async () => {
        const { rows, games, opponents } = await read();
        const left = gamesLeft(rows, games, opponents, all());
        const [team] = finderBoard(rows, [], left, opponents, null).combos;
        const three = finderBoard(rows, ['1628369', '1627759', '1628401'], left, opponents, null);
        expect(three.combos.length).toBeGreaterThan(4);
        for (const k of ['poss', 'oppPoss', 'pts', 'oppPts'] as const) expect(three.combos.reduce((n, c) => n + c[k], 0)).toBe(team[k]);
        // the opponents' average rating is what moves the net, and a season's schedule is close to average
        expect(Math.abs(team.adjusted! - team.net!)).toBeLessThan(2);
        expect(team.error!).toBeCloseTo(100 * 1.18 * Math.sqrt(1 / team.poss + 1 / team.oppPoss), 9);
    });
    test('?with= opens that combination\'s fives, all of them holding it', async () => {
        const { rows, games, opponents } = await read();
        const board = finderBoard(rows, ['1627759', '1628401'], gamesLeft(rows, games, opponents, all()), opponents, '01');
        expect(board.open).toBe('01');
        expect(board.fives.length).toBeGreaterThan(5);
        for (const f of board.fives) { expect(f.players).not.toContain('1627759'); expect(f.players).toContain('1628401'); }
    });
});

describe("groups of 4, 3 and 2 ('bball-lineup-sizes')", () => {
    test('a five has 5 fours, 10 threes and 10 pairs, and fewer that hold a pick', () => {
        const five = ['a', 'b', 'c', 'd', 'e'];
        expect([5, 4, 3, 2].map((n) => groupsOf(five, n).length)).toEqual([1, 5, 10, 10]);
        expect([4, 3, 2].map((n) => groupsOf(five, n, ['b']).length)).toEqual([4, 6, 4]);
        expect(groupsOf(five, 3, ['a', 'e'])).toEqual([['a', 'b', 'e'], ['a', 'c', 'e'], ['a', 'd', 'e']]);
        expect(groupsOf(['a', 'b'], 3)).toEqual([]);
    });
    test.each([['nba', BOS, [160, 545, 885]], ['mbb', 150, [60, 141, 169]]] as const)('%s: the season\'s groups are the producer\'s own, all of them', async (league, team, counts) => {
        // the lineups by game the units were counted from: the releases were corrected after lineup-finder.json.gz was made
        const real = sdv.rows.getMockImplementation()!;
        sdv.rows.mockImplementation(async (...a: unknown[]) => (a[1] === 'game_lineups_used' ? asRows(SIZES[league].used) : real(...a)));
        const { rows, games, opponents } = await retrieveFinder(league, 2026, team), left = gamesLeft(rows, games, opponents, all());
        for (const [i, size] of ([2, 3, 4] as const).entries()) {
            const want = asRows(SIZES[league]).filter((u) => u.n_players === size) as any[], board = finderBoard(rows, [], left, opponents, null, size);
            expect(want).toHaveLength(counts[i]);
            expect(board.fives.length + board.more).toBe(want.filter((u) => u.poss + u.opp_poss > 0).length);
            const by = new Map(want.map((u) => [[...u.lineup_id.split('-')].sort().join('-'), u]));
            expect(board.fives).toHaveLength(FIVES_SHOWN);
            for (const g of board.fives) {
                const u = by.get(g.id)!;
                expect([g.poss, g.oppPoss, g.pts, g.oppPts], g.id).toEqual([u.poss, u.opp_poss, u.pts, u.opp_pts]);
                expect(g.minutes).toBeCloseTo(u.minutes, 3);
                expect(g.net!).toBeCloseTo(u.net_rtg, 6);
            }
            expect(board.fives[0].poss + board.fives[0].oppPoss).toBe(Math.max(...want.map((u) => u.poss + u.opp_poss)));
        }
    });
    test('inside a combination every group holds who is on and nobody who is off, as the same question asked of its players', async () => {
        const { rows, games, opponents } = await read(), won = gamesLeft(rows, games, opponents, all({ result: 'won' }));
        const board = finderBoard(rows, ['1627759', '1628401'], won, opponents, '10', 3);
        expect([board.open, board.size, board.sizes]).toEqual(['10', 3, [5, 4, 3, 2]]);
        for (const g of board.fives) {
            expect(g.players).toHaveLength(3);
            expect(g.players).toContain('1627759');
            expect(g.players).not.toContain('1628401');
            const same = finderBoard(rows, [...g.players, '1628401'], won, opponents, '1110').combos.find((c) => c.key === '1110')!;
            expect({ ...same, key: undefined }).toEqual({ ...g, key: undefined, id: undefined, players: undefined });
        }
    });
    test('a size no bigger than the players on the floor is the fives', async () => {
        const { rows, games, opponents } = await read(), left = gamesLeft(rows, games, opponents, all());
        const board = finderBoard(rows, ['1627759', '1628401'], left, opponents, null, 2);
        expect([board.size, board.sizes]).toEqual([5, [5, 4, 3]]);
        expect(board).toEqual(finderBoard(rows, ['1627759', '1628401'], left, opponents, null));
    });
});

describe('a player\'s days with the team', () => {
    test('off the floor is the producer\'s own off line, for everyone Boston played', async () => {
        const { rows, games, opponents } = await read(), spans = await retrieveSpans('nba', 2026, BOS);
        expect(spans.size).toBe(21);
        let cut = 0;
        for (const p of SPANS) {
            const id = String(p.player_id), days = together(rows, games, [id], spans);
            if (days) cut++;
            const left = gamesLeft(rows.filter((r) => !days?.out.has(r.game_id)), games, opponents, all());
            expect(left.size, id).toBe(p.team_games_span);
            const off = finderBoard(rows, [id], left, opponents, null).combos.find((c) => c.key === '0')!;
            expect([off.poss, off.oppPoss, off.pts, off.oppPts], id).toEqual([p.poss_off, p.opp_poss_off, p.pts_off, p.opp_pts_off]);
            expect(off.net!, id).toBeCloseTo(p.net_rtg_off, 6);
        }
        expect(cut).toBe(8);
    });
    test('hurt until March is still with the team: Tatum\'s 66 missed games stay in', async () => {
        const { rows, games } = await read(), spans = await retrieveSpans('nba', 2026, BOS);
        expect(together(rows, games, ['1628369'], spans)).toBeNull();
        // two players: the days they share
        const two = together(rows, games, ['1628369', '202696'], spans)!;
        expect([two.from, two.to, 82 - two.out.size]).toEqual(['2026-02-04', '2026-04-12', 32]);
        // never teammates: Simons was traded the day Vucevic came
        const none = together(rows, games, ['1629014', '1630625'], spans)!;
        expect(none.from > none.to).toBe(true);
        expect(none.out.size).toBe(82);
    });
    test('college holds its roster all season: no read', async () => {
        expect((await retrieveSpans('mbb', 2026, 150)).size).toBe(0);
        expect(sdv.rows).not.toHaveBeenCalled();
    });
});

describe('the filters', () => {
    test('wins and losses, home and away, and the opponents\' thirds each split the 82 games', async () => {
        const { rows, games, opponents } = await read();
        const n = (f: Partial<FinderFilters>) => gamesLeft(rows, games, opponents, all(f)).size;
        const boston = F.nba.strength.find((t: any) => t.team_id === BOS);
        expect(boston).toBeTruthy();
        expect([n({ result: 'won' }) + n({ result: 'lost' }), n({ venue: 'home' }), n({ venue: 'away' })]).toEqual([82, 41, 41]);
        expect(n({ opponent: 'top' }) + n({ opponent: 'middle' }) + n({ opponent: 'bottom' })).toBe(82);
    });
    test('the last five of what is left, newest', async () => {
        const { rows, games, opponents } = await read();
        const won = gamesLeft(rows, games, opponents, all({ result: 'won' })), five = gamesLeft(rows, games, opponents, all({ result: 'won', recent: '5' }));
        expect(five.size).toBe(5);
        const date = new Map(games.map((g) => [g.id, g.date]));
        const oldest = [...five].map((id) => date.get(id)!).sort()[0];
        expect([...won].filter((id) => date.get(id)! > oldest).every((id) => five.has(id))).toBe(true);
    });
    test('college\'s dates read month first: the last ten games run into the tournament', async () => {
        const { rows, games, opponents } = await retrieveFinder('mbb', 2026, 150);
        const last = gamesLeft(rows, games, opponents, all({ recent: '10' }));
        const days = games.filter((g) => last.has(g.id)).map((g) => g.date).sort();
        expect(days).toHaveLength(10);
        expect(days[0] >= '2026-02-20' && days[9] >= '2026-03-15').toBe(true);
        expect(games.map((g) => g.date).sort()[0].startsWith('2025-11')).toBe(true);
    });
    test('the address: a made-up value is the default, a player off the team is dropped, five at most', () => {
        expect(parseFinderFilters(new URLSearchParams('opponent=best&result=won&games=7'))).toEqual(all({ result: 'won' }));
        expect(parsePicks('1,2,2,9,3,4,5,6', ['1', '2', '3', '4', '5', '6'])).toEqual(['1', '2', '3', '4', '5']);
    });
});

describe('the filters inside a game', () => {
    const on = (over: Partial<LogFilters>): LogFilters => ({ ...NO_LOG_FILTERS, ...over });
    const FOES = new Map<string, number | null>();
    const SPLITS: [string, Partial<LogFilters>][] = [
        ['all', {}], ['p1', { period: '1' }], ['p2', { period: '2' }], ['p3', { period: '3' }], ['p4', { period: '4' }], ['ot', { period: 'ot' }],
        ['clutch', { left: '5', score: 'close' }], ['garbage_time', { garbage: 'only' }], ['not_garbage_time', { garbage: 'out' }], ['leading', { score: 'ahead' }], ['trailing', { score: 'behind' }],
    ];
    for (const [league, team, least] of [['nba', BOS, 11], ['mbb', 150, 8]] as const) test(`${league}: the season and its most used fives are sportsdataverse-py's splits`, async () => {
        const regulation = regulationFor(league, 2026), log = teamPossessions(await retrieveTeamLog(league, 2026, team), team, league, regulation);
        const published = new Map<string, number[]>(LOG[league].team.map(([split, ...v]: [string, ...number[]]) => [split, v]));
        let seen = 0;
        for (const [split, f] of SPLITS) {
            const want = published.get(split);
            if (!want) continue;
            seen += 1;
            const rows = rowsFromLog(log, on(f), regulation, FOES);
            const sum = (some: typeof rows) => (['poss', 'opp_poss', 'pts', 'opp_pts', 'seconds'] as const).map((k) => some.reduce((n, r) => n + r[k]!, 0));
            const same = (got: number[], expected: number[], what: string) => { expect(got.slice(0, 4), what).toEqual(expected.slice(0, 4)); expect(got[4], what).toBeCloseTo(expected[4], 3); };
            same(sum(rows), want, split);
            const fives = LOG[league].fives.filter((r: any[]) => r[1] === split);
            for (const [id, , ...v] of fives) same(sum(rows.filter((r) => r.lineup_id === id)), v, `${split} ${id}`);
        }
        expect(seen).toBe(least);
    });
    test('unfiltered, the possessions by game and five are the finder\'s own, and the team\'s points', async () => {
        const { rows } = await read(), regulation = regulationFor('nba', 2026);
        const mine = rowsFromLog(teamPossessions(await retrieveTeamLog('nba', 2026, BOS), BOS, 'nba', regulation), on({}), regulation, FOES);
        const key = (r: any) => `${r.game_id}|${[...[1, 2, 3, 4, 5].map((i) => Number(r[`player_${i}`]))].sort((a, b) => a - b).join('-')}`;
        const poss = (some: readonly any[]) => some.filter((r) => r.poss + r.opp_poss > 0).map((r) => `${key(r)}|${r.poss}|${r.opp_poss}`).sort();
        expect(poss(mine)).toEqual(poss(rows));
        for (const k of ['pts', 'opp_pts'] as const) expect(mine.reduce((n, r) => n + r[k]!, 0)).toBe(rows.reduce((n, r) => n + r[k]!, 0));
    });
    test('ahead by ten is inside ahead; the last two minutes inside the last five', async () => {
        const regulation = regulationFor('nba', 2026), log = teamPossessions(await retrieveTeamLog('nba', 2026, BOS), BOS, 'nba', regulation);
        const n = (f: Partial<LogFilters>) => rowsFromLog(log, on(f), regulation, FOES).reduce((a, r) => a + r.poss! + r.opp_poss!, 0);
        expect(n({ score: 'up10' })).toBeLessThan(n({ score: 'ahead' }));
        expect(n({ score: 'down10' })).toBeLessThan(n({ score: 'behind' }));
        const late = [n({ left: '2' }), n({ left: '5' }), n({ left: '10' }), n({ period: '4' }) + n({ period: 'ot' })];
        expect(late).toEqual([...late].sort((a, b) => a - b));
        expect(late[0]).toBeGreaterThan(500);
    });
    test('average opponent shooting leaves the season\'s points allowed where they were, and the team\'s own alone', async () => {
        const regulation = regulationFor('nba', 2026), log = teamPossessions(await retrieveTeamLog('nba', 2026, BOS), BOS, 'nba', regulation);
        const rate = opponentRates(log);
        expect(rate.three!).toBeGreaterThan(0.3);
        expect(rate.free!).toBeGreaterThan(0.7);
        const made = rowsFromLog(log, on({}), regulation, FOES), even = rowsFromLog(log, on({ luck: 'average' }), regulation, FOES);
        expect(even.map((r) => r.pts)).toEqual(made.map((r) => r.pts));
        expect(even.reduce((n, r) => n + r.opp_pts!, 0)).toBeCloseTo(made.reduce((n, r) => n + r.opp_pts!, 0), 6);
        expect(even.some((r, i) => Math.abs(r.opp_pts! - made[i].opp_pts!) > 2)).toBe(true);
    });
    test('the address: halves have no third period, college no shooting option, a made-up value is the default', () => {
        const q = new URLSearchParams('period=3&left=5&score=close&garbage=maybe&luck=average');
        expect(parseLogFilters(q, 'nba', regulationFor('nba', 2026))).toEqual(on({ period: '3', left: '5', score: 'close', luck: 'average' }));
        expect(parseLogFilters(q, 'mbb', regulationFor('mbb', 2026))).toEqual(on({ left: '5', score: 'close' }));
        expect(LOG_KEYS).toHaveLength(5);
    });
});

describe('/<league>/lineups/find', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = async (league: 'nba' | 'mbb', query = '', flagOverrides = bballOnly('bball-lineup-finder')) => {
        const { default: Page } = league === 'nba' ? await import('../src/pages/nba/lineups/find.astro') : await import('../src/pages/mbb/lineups/find.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/lineups/find${query}`), locals: { preview: true, flagOverrides } as any });
    };
    test('no team, no read; a team, its season; two players, their combinations', async () => {
        expect(await (await page('nba')).text()).toContain('Pick a team to start.');
        expect(sdv.rows).not.toHaveBeenCalled();
        const team = await (await page('nba', `?team=${BOS}&season=2026`)).text();
        expect(team).toContain('82 games.');
        expect(team.match(/data-combo="/g)).toHaveLength(1);
        const two = await (await page('nba', `?team=${BOS}&season=2026&players=1627759,1628401&result=won`)).text();
        expect(two.match(/data-combo="/g)!.length).toBeGreaterThan(2);
        expect(two).toContain('With Brown and White: lineups');
        expect(two).toMatch(/games match\./);
        expect(withoutRoot(two)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
    });
    test('each combination with someone on the floor links to the season wall, behind its flags', async () => {
        const q = `?team=${BOS}&season=2026&players=1627759,1628401`;
        const html = await (await page('nba', q, bballOnly('bball-lineup-finder', 'bball-season-wall', 'bball-wall-group'))).text();
        const links = [...html.matchAll(/href="([^"]+)" data-flag="bball-wall-group"/g)].map((m) => m[1].replaceAll('&amp;', '&'));
        expect(links.sort()).toEqual(['', '&with=01', '&with=10'].map((w) => `/nba/teams/wall${q}${w}`)); // both off the floor is no group
        expect(await (await page('nba', q, bballOnly('bball-lineup-finder', 'bball-season-wall'))).text()).not.toContain('/teams/wall?');
    });
    test('two players bring the shot table, with one read, and only when no filter is inside a game', async () => {
        const asked = () => sdv.rows.mock.calls.filter((c) => c[1] === 'shot_lineups').length;
        const two = await (await page('nba', `?team=${BOS}&season=2026&players=1627759,1628401`)).text();
        expect(asked()).toBe(1);
        expect(two.match(/data-shots="/g)).toHaveLength(4);
        expect(two).toContain('Brown with White');
        expect(two.match(/data-pair="/g)).toHaveLength(56);
        expect(withoutRoot(two)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
        for (const q of ['players=1627759', 'players=1627759,1628401,1628369', 'players=1627759,1628401&left=5']) expect(await (await page('nba', `?team=${BOS}&season=2026&${q}`)).text()).not.toContain('finder-shots');
        expect(asked()).toBe(1);
    });
    test('the days with the team come before the last ten games, and the page says so', async () => {
        const text = async (q: string) => (await (await page('nba', `?team=${BOS}&season=2026&${q}`)).text()).replace(/\s+/g, ' ');
        const asked = () => sdv.rows.mock.calls.filter((c) => c[1] === 'player_on_off').length;
        expect(await text('')).not.toContain('Only games from');
        expect(asked()).toBe(0);
        expect(await text('players=1629014')).toMatch(/51 games\. Only games from Oct 22 to Feb 4 count, when [^<]* was on the team\./);
        expect(asked()).toBe(1);
        expect(await text('players=1629014&games=10')).toMatch(/10 games match\. Only games from Oct 22 to Feb 4 count/);
        expect(await text('players=1627759')).toContain('82 games.</p>');
        // Simons left the day Vucevic came: no row of dashes in the grid of pairs
        const after = await text('players=202696');
        expect(after.match(/data-pair="/g)).toHaveLength(56);
        expect(after).not.toContain('1629014-');
        const apart = await text('players=1629014,1630625');
        expect(apart).toMatch(/0 games\. [^<]* and [^<]* were never on the team at the same time in 2025-26\./);
        expect(apart).not.toContain('finder-combos');
        expect(apart).not.toContain('finder-shots');
        expect(withoutRoot(apart)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
    });
    test('the page stands without the shots', async () => {
        const real = sdv.rows.getMockImplementation()!;
        sdv.rows.mockImplementation(async (...a: unknown[]) => { if (a[1] === 'shot_lineups') throw new Error('timed out'); return real(...a); });
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const res = await page('nba', `?team=${BOS}&season=2026&players=1627759,1628401`), html = await res.text();
        expect(res.status).toBe(200);
        expect(html).toContain('finder-pairs');
        expect(html).not.toContain('finder-shots');
        expect(err).toHaveBeenCalled();
        err.mockRestore();
    });
    test('college reads its own box for the names and the games', async () => {
        const html = await (await page('mbb', '?team=150&season=2026')).text();
        expect(html).toContain('38 games.');
        expect(html).not.toMatch(/>#\d{6,}/);
        expect(sdv.season).not.toHaveBeenCalled();
    });
    test('college: a game against a team with no rating is in the net and not in the adjusted net', async () => {
        const { rows, games, opponents } = await retrieveFinder('mbb', 2026, 150);
        const left = gamesLeft(rows, games, opponents, all());
        const [season] = finderBoard(rows, [], left, opponents, null).combos;
        expect(season.adjusted).not.toBeNull();
        const foe = rows[0].opp_team_id, without = opponents.filter((o) => o.team_id !== foe);
        const [less] = finderBoard(rows, [], left, without, null).combos;
        const [rest] = finderBoard(rows.filter((r) => r.opp_team_id !== foe), [], left, opponents, null).combos;
        expect(less.net).toBe(season.net);
        expect(less.adjusted).toBeCloseTo(rest.adjusted!, 9);
    });
    test('the possessions are read only for a filter that needs them, and the note says how they count', async () => {
        const tables = () => sdv.rows.mock.calls.map((c) => c[1]);
        const plain = await (await page('nba', `?team=${BOS}&season=2026&result=won`)).text();
        expect(tables()).not.toContain('possessions');
        expect(plain).not.toContain('finder-log-note');
        expect(plain).toContain('3rd quarter');
        const clutch = await (await page('nba', `?team=${BOS}&season=2026&players=1627759&left=5&score=close`)).text();
        expect(tables().filter((t) => t === 'possessions')).toHaveLength(2);
        expect(clutch).toContain('finder-log-note');
        expect(clutch.match(/data-combo="/g)).toHaveLength(2);
        expect(withoutRoot(clutch)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
        const none = await (await page('nba', `?team=${BOS}&season=2026&period=1&left=5`)).text();
        expect(none).toContain('No possessions match these filters.');
        const duke = await (await page('mbb', '?team=150&season=2026&period=2&garbage=out')).text();
        expect(duke).toContain('2nd half');
        expect(duke).not.toContain('3rd');
        expect(duke).not.toContain('finder-luck');
        expect(duke).not.toMatch(/>#\d{6,}/);
    });
    describe("the player grid ('bball-lineup-grid')", () => {
        const GRID = bballOnly('bball-lineup-finder', 'bball-lineup-grid', 'bball-lineup-shotchart');
        const grid = async (q: string, flags = GRID) => (await (await page('nba', `?team=${BOS}&season=2026${q}`, flags)).text());
        const tiles = (html: string) => new Map([...html.matchAll(/<a class="btn btn-sm[^"]*" href="([^"]+)" rel="nofollow" data-player="(\d+)" data-state="(\w+)"/g)].map((m) => [m[2], { to: new URLSearchParams(m[1].replaceAll('&amp;', '&').split('?')[1].split('#')[0]), state: m[3] }]));
        test('everyone who played is a button, and three taps go on, off and out', async () => {
            const html = await grid(''), all = tiles(html);
            expect(all.size).toBe(new Set((await read()).rows.flatMap((r) => [r.player_1, r.player_2, r.player_3, r.player_4, r.player_5])).size);
            expect(html).not.toContain('finder-picks');
            expect(all.get('1627759')!.to.get('players')).toBe('1627759');
            const on = tiles(await grid('&players=1627759&result=won')).get('1627759')!;
            expect([on.state, on.to.get('players'), on.to.get('with'), on.to.get('result')]).toEqual(['on', '1627759', '0', 'won']);
            const off = tiles(await grid('&players=1627759&with=0')).get('1627759')!;
            expect([off.state, off.to.get('players'), off.to.get('with')]).toEqual(['off', null, null]);
        });
        test('the group opens its own lineups, and the shot chart gets the same one', async () => {
            const html = await grid('&players=1627759,1628401&with=10');
            expect(html).toContain('Brown on the floor, White off it.');
            expect(html).toMatch(/data-combo="10" class="table-active"/);
            expect(html).toContain(`href="/nba/team/${BOS}?season=2026&amp;p=1627759&amp;s=on&amp;p=1628401&amp;s=off#lineup-shots"`);
            expect(withoutRoot(html)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
            expect(await grid('&players=1627759', bballOnly('bball-lineup-finder', 'bball-lineup-grid'))).not.toContain('finder-group-shots');
        });
        test('a full group takes nobody else, and one that never played says so instead of opening another', async () => {
            const { rows } = await read(), five = rows[0].lineup_id.split('-');
            const full = await grid(`&players=${five.join(',')}`);
            expect([...tiles(full).values()].map((t) => t.state)).toEqual(['on', 'on', 'on', 'on', 'on']);
            // four of a five that did play, and somebody the four never had as the fifth
            const played = new Set(rows.map((r) => r.lineup_id)), ids = [...new Set(rows.flatMap((r) => r.lineup_id.split('-')))];
            const never = ids.map((id) => [...five.slice(0, 4), id]).find((f) => new Set(f).size === 5 && !played.has([...f].sort((a, b) => Number(a) - Number(b)).join('-')))!;
            const none = await grid(`&players=${never.join(',')}`);
            expect(none).toContain('That never happened in the games counted.');
            expect(none).not.toContain('id="finder-fives"');
            expect(none).not.toContain('table-active');
            expect(none).toContain('finder-combos');
        });
        test('off: the list, as it was', async () => {
            const html = await grid('&players=1627759', bballOnly('bball-lineup-finder'));
            expect(html).toContain('finder-picks');
            expect(html).not.toContain('lineup-grid');
        });
        test('the address, both ways', () => {
            const both = readGroup(['1', '2'], '10');
            expect(readGroup(['1', '2'], '1')).toEqual({ players: ['1', '2'], bits: '11' });
            expect(readGroup(['1', '2'], '1x')).toEqual({ players: ['1', '2'], bits: '11' });
            expect([groupWith(both), groupWith(readGroup(['1'], null))]).toEqual(['10', '']);
            expect(tapPlayer(both, '3')).toEqual({ players: ['1', '2', '3'], bits: '101' });
            expect(tapPlayer(both, '1')).toEqual({ players: ['1', '2'], bits: '00' });
            expect(tapPlayer(both, '2')).toEqual({ players: ['1'], bits: '1' });
            expect(tapPlayer({ players: ['1', '2', '3', '4', '5'], bits: '11111' }, '6')).toBeNull();
            expect(groupText({ players: ['1'], bits: '0' }, (id) => `P${id}`)).toBe('P1 off the floor');
            expect(finderGroupHref('nba', BOS, 2026, both)).toBe(`/nba/lineups/find?team=${BOS}&season=2026&players=1,2&with=10`);
            expect(shotGroupHref('mbb', 150, 2026, both)).toBeNull();
            expect(groupOfFilters([{ id: '1', on: true }, { id: '2', on: false }])).toEqual(both);
        });
        test('the shot chart links the group back', async () => {
            const data = { side: 'offense', filters: [{ id: '1', on: true }, { id: '2', on: false }], options: [{ id: '1', name: 'A', shots: 1 }, { id: '2', name: 'B', shots: 1 }], oppFilters: [], oppOptions: [], line: { attempts: 0, makes: 0, fgPct: null, efgPct: null }, hex: null, total: 9, unknown: 0 };
            const chart = (finder: boolean) => container.renderToString(LineupShotChart, { props: { view: { status: 'ok', data }, teamName: 'Boston', seasonLabel: '2025-26', scope: 'season', basePath: '/x', params: new URLSearchParams(), ...(finder ? { finder: (g: any) => finderGroupHref('nba', BOS, 2026, g) } : {}) } as any });
            expect(await chart(true)).toContain(`href="/nba/lineups/find?team=${BOS}&amp;season=2026&amp;players=1,2&amp;with=10"`);
            expect(await chart(false)).not.toContain('lineup-shots-finder');
        });
    });
    describe("the size select ('bball-lineup-sizes')", () => {
        const sized = async (q: string, ...more: Parameters<typeof bballOnly>) => (await (await page('nba', `?team=${BOS}&season=2026${q}`, bballOnly('bball-lineup-finder', 'bball-lineup-sizes', ...more))).text()).replace(/\s+/g, ' ');
        const options = (html: string) => [...html.match(/<select id="finder-size".*?<\/select>/)![0].matchAll(/value="([^"]+)"( selected)?[^>]*>([^<]+)</g)].map((m) => [m[3], !!m[2], m[1].replaceAll('&amp;', '&')]);
        test('four sizes, the address keeps the rest, and each group opens as the picks', async () => {
            const html = await sized('&players=1627759&with=0&result=won&unit=4');
            const at = `/nba/lineups/find?season=2026&team=${BOS}&players=1627759&result=won&with=0`;
            expect(options(html)).toEqual([['Lineups of 5', false, `${at}#finder-fives`], ['Groups of 4', true, `${at}&unit=4#finder-fives`], ['Groups of 3', false, `${at}&unit=3#finder-fives`], ['Pairs', false, `${at}&unit=2#finder-fives`]]);
            expect(html).toContain('With none of them: groups of 4</h2>');
            expect(html).toContain('finder-size-note');
            const ids = [...html.matchAll(/data-five="([\d-]+)".*?href="([^"]+)"/g)];
            expect(ids).toHaveLength(FIVES_SHOWN);
            for (const [, id, href] of ids) {
                const q = new URLSearchParams(href.replaceAll('&amp;', '&').split('?')[1]);
                expect([q.get('players')!.split(',').sort().join('-'), q.get('with'), q.get('unit'), q.get('result')]).toEqual([id, null, null, 'won']);
            }
            expect(withoutRoot(html)).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
        });
        test('the address reaches the page: the cached entrypoint drops a parameter it does not know', async () => {
            const { keyedRequest } = await import('../src/utils/cacheKey');
            expect(new URL(keyedRequest(new Request(`https://gameonpaper.com/nba/lineups/find?team=${BOS}&unit=4&players=1627759&with=0`)).url).search).toBe(`?players=1627759&team=${BOS}&unit=4&with=0`);
        });
        test('it works on the possessions too, and the sizes shrink with the players on the floor', async () => {
            expect(await sized('&left=5&score=close&unit=3')).toContain('Groups of 3</h2>');
            expect(options(await sized('&players=1627759,1628401')).map((o) => o[0])).toEqual(['Lineups of 5', 'Groups of 4', 'Groups of 3']);
            expect(await sized(`&players=${(await read()).rows[0].lineup_id.replaceAll('-', ',')}`)).not.toContain('id="finder-size"');
        });
        test('off: the fives, whatever the address says', async () => {
            const html = async (q: string) => withoutRoot(await (await page('nba', `?team=${BOS}&season=2026${q}`)).text());
            expect(await html('&unit=4')).toBe(await html(''));
            expect(await html('')).not.toContain('finder-size');
        });
    });
    test('a failed read is the 503', async () => {
        sdv.rows.mockRejectedValue(new Error('503'));
        expect((await page('nba', `?team=${BOS}&season=2026`)).status).toBe(503);
    });
});

test('teammates who share a surname can be told apart', () => {
    const names = (...all: string[]) => [...shortNames(all.map((name, i) => ({ id: String(i), name }))).values()];
    expect(names('Cameron Boozer', 'Cayden Boozer', 'Isaiah Evans')).toEqual(['Cameron Boozer', 'Cayden Boozer', 'Evans']);
    expect(names('Marcus Morris', 'Markieff Morris', 'Seth Curry', 'Stephen Curry')).toEqual(['Marcus Morris', 'Markieff Morris', 'Seth Curry', 'Stephen Curry']);
    expect(names('Jaylen Brown', 'Troy Brown', 'Nene')).toEqual(['J. Brown', 'T. Brown', 'Nene']);
});
