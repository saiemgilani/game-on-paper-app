// The basketball prediction tracker's log by date ('bball-prediction-log', ACC-2026-0460). Real games: the 82 of one NBA team's
// 2025-26 season, each with its pregame projection, closing line and final margin (fixtures schedule-context*-nba-2026).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { PredictionRecord } from '../src/utils/predictions';
import { predictionLog } from '../src/utils/predictionLog';
import { bballOnly } from './helpers/flags';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const rows = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => rows.fn(...a) }));
import { readTrackerSpreads } from '../src/resources/predictions';
import PredictionLog from '../src/components/nba/PredictionLog.astro';

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const LINES = gz('schedule-context-nba-2026').lines as { game_id: number; spread_home_close: number; home_margin: number }[];
const PROJ = new Map((gz('schedule-context-proj-nba-2026').proj as any[]).map((p) => [p.game_id, p.wp_prior_exp_home_margin as number]));
/** The fixture carries no dates: the games go two a day from a fixed one, at 00:30 UTC (the evening before, Eastern). */
const record = (g: (typeof LINES)[number], i: number): PredictionRecord => {
    const kickoff = new Date(Date.UTC(2027, 0, 5 + Math.floor(i / 2), 0, 30)).toISOString();
    const margin = PROJ.get(g.game_id)!;
    return { v: 1, league: 'nba', season: 2027, seasonType: 2, week: null, gameId: String(g.game_id), kickoff, home: { id: '1', abbr: 'H' }, away: { id: '2', abbr: 'A' }, neutral: false,
        margin, pHome: 0.5, basis: 2027, at: Date.parse(kickoff) - 3_600_000, final: { home: 100 + g.home_margin, away: 100, at: 0 } };
};
const RECORDS = LINES.map(record);
const SPREADS = new Map(LINES.map((l) => [String(l.game_id), l.spread_home_close]));
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;

describe('predictionLog', () => {
    test('the season row: both misses and both records, over the same 82 games', () => {
        const { season, days } = predictionLog(RECORDS, SPREADS);
        expect(season.all.games).toBe(82);
        expect(season.ours).toEqual(season.all);
        expect(season.ours.miss).toBeCloseTo(mean(LINES.map((l) => Math.abs(PROJ.get(l.game_id)! - l.home_margin))), 10);
        // the home side is favored by a negative spread: the line's margin is its opposite
        expect(season.line.miss).toBeCloseTo(mean(LINES.map((l) => Math.abs(l.spread_home_close + l.home_margin))), 10);
        // measured on these games: 12.6 points for the projection, 11.1 for the close; the close with its sign flipped is 23.7
        expect(season.line.miss!).toBeLessThan(14);
        expect(season.line.correct).toBe(LINES.filter((l) => l.spread_home_close * l.home_margin < 0).length);
        expect(days).toHaveLength(41);
        expect(days.reduce((n, d) => n + d.all.games, 0)).toBe(82);
    });
    test('newest day first, by the Eastern day of the start', () => {
        const { days } = predictionLog(RECORDS, SPREADS);
        expect(days.at(-1)!.day).toBe('2027-01-04');
        expect([...days].sort((a, b) => b.day!.localeCompare(a.day!))).toEqual(days);
    });
    test('a game with no line counts for the projection alone; one recorded after its start, or not final, for nothing', () => {
        const [a, b, c, d] = RECORDS;
        const { season } = predictionLog([a, b, { ...c, at: Date.parse(c.kickoff) + 1 }, { ...d, final: undefined }], new Map([[a.gameId, SPREADS.get(a.gameId)!]]));
        expect([season.all.games, season.ours.games, season.line.games]).toEqual([2, 1, 1]);
    });
    test('the line saved before the start is used over the closing one; one read at or after it is not', () => {
        const [a, b] = RECORDS;
        const start = Date.parse(a.kickoff);
        const saved = (at: number) => ({ ...a, line: { spread: SPREADS.get(a.gameId)! - 4, book: 'DraftKings', at } });
        const miss = (r: PredictionRecord) => predictionLog([r], SPREADS).season.line.miss;
        expect(miss(saved(start - 1))).toBeCloseTo(Math.abs(LINES[0].spread_home_close - 4 + LINES[0].home_margin), 10);
        expect(miss(saved(start))).toBe(miss(a));
        // no closing lines at all: the game with its own line still counts
        expect(predictionLog([saved(start - 1), b], new Map()).season.line.games).toBe(1);
    });
    test('an even line names no winner but still has a miss', () => {
        const { season } = predictionLog([RECORDS[0]], new Map([[RECORDS[0].gameId, 0]]));
        expect(season.line).toEqual({ games: 1, correct: 0, decided: 0, miss: Math.abs(LINES[0].home_margin) });
    });
});

describe('readTrackerSpreads', () => {
    const locals = (...on: string[]) => ({ preview: true, flagOverrides: bballOnly(...on) }) as any;
    beforeEach(() => { rows.fn.mockReset(); });
    test('off, or nothing scored yet: no read', async () => {
        expect(await readTrackerSpreads(locals(), 'nba', 2027, RECORDS)).toBeUndefined();
        expect(await readTrackerSpreads(locals('bball-prediction-log'), 'nba', 2027, RECORDS.map((r) => ({ ...r, final: undefined })))).toBeUndefined();
        expect(rows.fn).not.toHaveBeenCalled();
    });
    test('on: the close, else the open, else no line; a failed read is null', async () => {
        rows.fn.mockResolvedValueOnce([{ game_id: 1, spread_home_open: 3, spread_home_close: -2.5 }, { game_id: 2, spread_home_open: 4, spread_home_close: null }, { game_id: 3, spread_home_open: null, spread_home_close: null }]);
        expect(await readTrackerSpreads(locals('bball-prediction-log'), 'nba', 2027, RECORDS)).toEqual(new Map([['1', -2.5], ['2', 4]]));
        expect(rows.fn.mock.calls[0].slice(1, 3)).toEqual(['game_lines', { season: '2027', select: 'game_id,season,spread_home_open,spread_home_close', limit: '8000' }]);
        rows.fn.mockRejectedValueOnce(new Error('503'));
        expect(await readTrackerSpreads(locals('bball-prediction-log'), 'nba', 2027, RECORDS)).toBeNull();
    });
});

test('the table: a season row over the days; without lines the line columns go, and a failed read says so', async () => {
    const container = await AstroContainer.create();
    const html = (spreads: Map<string, number> | null) => container.renderToString(PredictionLog, { props: { records: RECORDS, spreads } });
    const full = await html(SPREADS);
    expect(full.match(/data-day="/g)).toHaveLength(42);
    expect(full).toContain('Games with a line');
    expect(full).not.toMatch(/NaN|undefined/);
    const none = await html(new Map());
    expect(none).not.toContain('Games with a line');
    expect(none).not.toContain('unavailable');
    expect(await html(null)).toContain('The market lines are temporarily unavailable.');
    const saved = await container.renderToString(PredictionLog, { props: { records: [{ ...RECORDS[0], line: { spread: -3, book: 'DraftKings', at: RECORDS[0].at } }, RECORDS[1]], spreads: null } });
    expect(saved).toContain('Games with a line');
    expect(saved).toContain('Some market lines are temporarily unavailable.');
});
