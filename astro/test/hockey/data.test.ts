// The hockey pages' readers and joins, on real rows of our own release files (test/fixtures/nhl, see fixtures/README.md).
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { memKV } from '../helpers/memKV';

const kv = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('cloudflare:workers', () => ({ env: { get SDV_API_CACHE() { return kv.current; } } }));

import { readCsv } from '../../src/features/hockey/csv';
import { forecastRecord, joinGames, joinGoalies, joinSkaters, loadGoalies, newestRatings, readPlayers, type Game } from '../../src/features/hockey/data';
import { currentSeason, isDay, parseSeason, percentiles } from '../../src/features/hockey/filters';
import { openingDay, rankRows, rankTeams } from '../../src/features/hockey/route';
import { nhlTeam } from '../../src/features/hockey/teams';

const fix = (name: string) => readFileSync(new URL(`../fixtures/nhl/${name}.csv`, import.meta.url)).toString();
const roster = readPlayers(fix('rosters_2027'));
const lines = (name: string) => fix(name).trim().split('\n').slice(1).map((l) => l.split(','));

describe('readCsv', () => {
    test('quotes, doubled quotes, line breaks in a field, CRLF and a byte order mark', () => {
        expect(readCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n"two\nlines",3\r\n', ['a', 'b'])).toEqual([{ a: 'x, y', b: 'say "hi"' }, { a: 'two\nlines', b: '3' }]);
    });
    test('a renamed column, an empty file and a file cut off inside a quote are errors, not empty tables', () => {
        expect(() => readCsv('a,b\n1,2\n', ['a', 'war'])).toThrow(/no column war/);
        expect(() => readCsv('', ['a'])).toThrow(/empty/);
        expect(() => readCsv('a\n"cut', ['a'])).toThrow(/quoted/);
    });
});

describe('the joins', () => {
    test('a traded player has both teams, in the order he dressed for them', () => {
        const traded = Object.entries(roster).filter(([, p]) => p.teams.length > 1);
        expect(traded.length).toBeGreaterThanOrEqual(3);
        for (const [id, p] of traded) {
            const first = (team: string) => lines('rosters_2027').filter((r) => r[0] === id && r[4] === team).map((r) => r[9]).sort()[0];
            expect(p.teams.map(first)).toEqual(p.teams.map(first).sort());
        }
    });
    test('every skater of the file but the goalie, with the file\'s own numbers', () => {
        const skaters = joinSkaters(fix('nhl_skater_war_2027'), fix('nhl_skater_rapm_2027'), roster);
        const war = lines('nhl_skater_war_2027');
        const goalies = war.filter((r) => roster[r[1]]?.position === 'G');
        expect(goalies).toHaveLength(1);
        expect(skaters).toHaveLength(war.length - 1);
        for (const s of skaters) {
            const r = war.find((x) => x[1] === s.id)!;
            expect(s.war).toBe(Number(r[9]));
            expect(s.evOff + s.evDef + s.pp + s.pk + s.pens + s.faceoffs).toBeCloseTo(s.gar, 6);
            expect(s.net === null).toBe(!lines('nhl_skater_rapm_2027').some((x) => x[1] === s.id));
            if (s.net !== null) expect(s.off! + s.def!).toBeCloseTo(s.net, 6);
        }
    });
    test('a player the roster does not name is left out', () => {
        const [id] = Object.entries(roster).find(([k, p]) => p.position !== 'G' && lines('nhl_skater_war_2027').some((r) => r[1] === k))!;
        const { [id]: _, ...rest } = roster;
        expect(joinSkaters(fix('nhl_skater_war_2027'), fix('nhl_skater_rapm_2027'), rest).some((s) => s.id === id)).toBe(false);
    });
    test('goals saved is expected goals less goals allowed', () => {
        const goalies = joinGoalies(fix('nhl_goalie_gsax_2027'), roster);
        expect(goalies).toHaveLength(11);
        for (const g of goalies) expect(g.gsax).toBeCloseTo(g.xga - g.ga, 6);
    });
});

describe('newestRatings', () => {
    const file = fix('nhl_team_ratings_2027');
    test('all 32 teams, from the last day a team\'s games went up; the days still to come repeat it', () => {
        const got = newestRatings(file)!;
        expect(got.before).toBe('2026-12-26');
        expect(got.teams).toHaveLength(32);
        expect(file).toContain('2026-12-31');
        for (const t of got.teams) expect(t.xgf - t.xga).toBeCloseTo(t.net, 6);
    });
    test('null before anyone has played', () => {
        const [head, ...rows] = file.trim().split('\n');
        expect(newestRatings([head, ...rows.map((r) => r.split(',').map((v, i) => (i === 8 ? '0' : v)).join(','))].join('\n'))).toBeNull();
    });
    test('expected goals against ranks low to high', () => {
        const rows = rankTeams(newestRatings(file)!, 'xga');
        expect(rows[0].cells.xga.value).toBe(Math.min(...rows.map((r) => r.row.xga)));
        expect(rows[0].cells.xga.pct).toBe(100);
        expect(rankTeams(newestRatings(file)!, 'net')[0].cells.net.pct).toBe(100);
    });
});

describe('games', () => {
    const games = joinGames(fix('nhl_schedule_2027'), fix('nhl_game_predictions_2027'));
    test('scores only when final, no forecast before a team has played', () => {
        expect(games).toHaveLength(26);
        const later = games.filter((g) => g.date >= '2026-12-31');
        expect(later.length).toBeGreaterThan(5);
        for (const g of later) expect([g.homeScore, g.awayScore, g.homeWin === null]).toEqual([null, null, false]);
        const opener = games.find((g) => g.id === '2026020017')!;
        expect(opener).toMatchObject({ homeScore: 0, awayScore: 2, homeWin: null, margin: null, total: null, tie: null });
    });
    test('the record: 11 finished games with a forecast, 6 of them won by the favorite, counted by hand from the two files', () => {
        const record = forecastRecord(games)!;
        expect([record.games, record.right]).toEqual([11, 6]);
        const even = { ...games.find((g) => g.homeScore !== null && g.homeWin !== null)!, homeWin: 0.5 } as Game;
        expect(forecastRecord([even])).toMatchObject({ games: 1, right: 0, brier: 0.25 });
        expect(forecastRecord([])).toBeNull();
    });
    test('the day to open on', () => {
        const days = ['2026-12-26', '2026-12-31'];
        expect(openingDay(days, '2026-12-28')).toBe('2026-12-31');
        expect(openingDay(days, '2027-07-01')).toBe('2026-12-31');
        expect(openingDay([], '2027-07-01')).toBeUndefined();
    });
});

describe('filters', () => {
    test('a season runs from September 1 in New York, so opening night (September 29 in 2026) is in it', () => {
        expect(currentSeason(new Date('2026-09-01T03:00:00Z'))).toBe(2026);
        expect(currentSeason(new Date('2026-09-29T23:30:00Z'))).toBe(2027);
        expect([parseSeason(null, 2027), parseSeason('2010', 2027), parseSeason('2028', 2027), parseSeason('2011', 2027)]).toEqual([undefined, null, null, 2011]);
    });
    test('only days that exist', () => {
        expect(['2026-12-31', '2028-02-29', '2027-02-29', '2026-12-45', '2026-13-01', '2026-1-1', ''].map(isDay)).toEqual([true, true, false, false, false, false, false]);
    });
    test('ties share a rank and a color, blanks sort last either way', () => {
        const rows = [{ v: 1 }, { v: null }, { v: 3 }, { v: 3 }];
        const ranks = (asc: boolean) => rankRows(rows, ['v'] as const, (r) => r.v, 'v', asc).map((r) => [r.row.v, r.rank]);
        expect(ranks(false)).toEqual([[3, 1], [3, 1], [1, 3], [null, 4]]);
        expect(ranks(true)).toEqual([[1, 1], [3, 2], [3, 2], [null, 4]]);
        expect(percentiles([1, null, 3, 3])).toEqual([0, null, 50, 50]);
    });
    test('Utah was the Hockey Club for one season', () => {
        expect(nhlTeam('UTA', 2025).name).toContain('Hockey Club');
        expect(nhlTeam('UTA', 2026).name).toContain('Mammoth');
        for (const p of Object.values(roster)) for (const t of p.teams) expect(nhlTeam(t).name).not.toBe(t);
    });
});

describe('what is saved', () => {
    const answers = new Map<string, Response | (() => Response)>();
    let asked: string[];
    beforeEach(() => {
        kv.current = memKV();
        asked = [];
        answers.clear();
        vi.stubGlobal('fetch', async (u: unknown) => {
            const file = String(u).split('/').at(-1)!;
            asked.push(file);
            const a = answers.get(file);
            return typeof a === 'function' ? a() : new Response(null, { status: 404 });
        });
    });
    afterEach(() => vi.unstubAllGlobals());
    const good = () => {
        answers.set('nhl_goalie_gsax_2027.csv', () => new Response(fix('nhl_goalie_gsax_2027')));
        answers.set('rosters_2027.csv', () => new Response(fix('rosters_2027')));
        answers.set('timestamp.json', () => new Response('{"last_updated":"2026-12-27 01:45:00 EST"}'));
    };
    test('a season is read once, with the day its file was updated', async () => {
        good();
        const first = await loadGoalies(2027, 2027);
        expect(first).toMatchObject({ updated: '2026-12-27' });
        const reads = asked.length;
        expect(await loadGoalies(2027, 2027)).toEqual(first);
        expect(asked).toHaveLength(reads);
    });
    test('a missing file is null and is asked for again', async () => {
        expect(await loadGoalies(2027, 2027)).toBeNull();
        good();
        expect((await loadGoalies(2027, 2027))!.goalies).toHaveLength(11);
    });
    test('a failed read throws and is not saved as an empty season', async () => {
        good();
        answers.set('nhl_goalie_gsax_2027.csv', () => new Response('busy', { status: 503 }));
        await expect(loadGoalies(2027, 2027)).rejects.toThrow(/503/);
        good();
        expect((await loadGoalies(2027, 2027))!.goalies).toHaveLength(11);
    });
    test('without its timestamp the season still loads', async () => {
        good();
        answers.set('timestamp.json', () => new Response('busy', { status: 503 }));
        expect(await loadGoalies(2027, 2027)).toMatchObject({ updated: null });
    });
    test('a past season has no date: the release names only its newest upload', async () => {
        good();
        expect(await loadGoalies(2027, 2028)).toMatchObject({ updated: null });
        expect(asked).not.toContain('timestamp.json');
    });
});
