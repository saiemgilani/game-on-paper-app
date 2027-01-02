import { beforeEach, describe, expect, test, vi } from 'vitest';
import { BASKETBALL } from '../src/basketball/config';
import { retrieveGeiLadder } from '../src/resources/geiLadder';
import { readTrackerSpreads } from '../src/resources/predictions';
import { decodeTable, type TableCheck } from '../src/resources/sdv/response';
import { isFeatureEnabled } from '../src/utils/features';
import { geiRamp } from '../src/utils/geiRamp';
import { predictionLog } from '../src/utils/predictionLog';
import type { PredictionRecord } from '../src/utils/predictionScores';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const read = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...args: unknown[]) => read(...args),
}));

const preview = { preview: true } as App.Locals;
const at = Date.parse('2030-02-01T22:00Z');
function forecast(id: number): PredictionRecord {
    return {
        v: 1, league: 'wbb', season: 2030, seasonType: 2, week: null, gameId: String(id), kickoff: '2030-02-01T23:00Z',
        home: { id: '101', abbr: 'H' }, away: { id: '202', abbr: 'A' }, neutral: false,
        margin: 3, pHome: 0.6, basis: 2030, at, final: { home: 70, away: 66, at: at + 14400000 },
    };
}
const quote = { game_id: 1, season: 2030, spread_home_open: -3, spread_home_close: -2 };
const finals = Array.from({ length: 101 }, (_, i) => ({ game_id: i + 1, season: 2030, completed: true, gei: i / 10 }));
function reply(data: unknown[], metadata = {}) {
    read.mockImplementationOnce((_source, table, _query, _ttl, _strict, _timeout, check: TableCheck) =>
        decodeTable({ count: data.length, next: null, data, ...metadata }, table, check).data);
}
beforeEach(() => { read.mockReset(); });

describe('basketball season reads', () => {
    test('preview gates stay closed to ordinary visitors and do not read lines', async () => {
        for (const key of ['bball-gei', 'bball-prediction-log'] as const) {
            expect(isFeatureEnabled(key, {} as App.Locals)).toBe(false);
            expect(isFeatureEnabled(key, preview)).toBe(true);
        }
        expect(await readTrackerSpreads({} as App.Locals, 'wbb', 2030, [forecast(1)])).toBeUndefined();
        expect(await readTrackerSpreads(preview, 'wbb', 2030, [])).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });

    test('matches only priced games, prefers the saved pregame line and keeps pick’em zero', async () => {
        const records = [1, 2, 3, 4].map(forecast);
        records[0].line = { spread: -4, book: 'Synthetic', at };
        records[1].line = { spread: 8, book: 'Synthetic', at: at + 3600000 };
        reply([quote, { ...quote, game_id: 2, spread_home_close: null },
            { ...quote, game_id: 3, spread_home_close: 0 }]);
        const prices = await readTrackerSpreads(preview, 'wbb', 2030, records);
        expect(prices?.get('1')).toBe(-2);
        const { season } = predictionLog(records, prices!);
        expect([season.all.games, season.ours.games, season.line.games]).toEqual([4, 3, 3]);
        expect(season.line.miss).toBeCloseTo(5 / 3);
        expect(season.line.decided).toBe(2);
    });

    test('rejects ambiguous or partial fallback prices without losing the stored forecast', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            reply([quote, { ...quote, game_id: '1' }]);
            reply([quote], { next: 'more' });
            reply([quote], { count: 2 });
            reply([{ ...quote, season: 2029 }]);
            reply([{ ...quote, spread_home_close: '' }]);
            reply([{ ...quote, spread_home_open: Infinity }]);
            const record = forecast(1);
            record.line = { at, spread: -4, book: 'Synthetic' };
            for (let i = 0; i < 6; i++) {
                const prices = await readTrackerSpreads(preview, 'wbb', 2030, [record]);
                expect(prices).toBeNull();
                expect(predictionLog([record], prices ?? new Map()).season.line.miss).toBe(0);
            }
        } finally { log.mockRestore(); }
    });

    test.each(['mbb', 'wbb', 'nba', 'wnba'] as const)('%s shades only a complete, labelled season', async (league) => {
        reply(finals.slice(0, 99));
        reply(finals.map((r) => ({ ...r, season: 2029 })));
        const ladder = await retrieveGeiLadder(league, 2030);
        expect(read.mock.calls.map(([source]) => source)).toEqual(Array(2).fill(BASKETBALL[league].gamesSource));
        expect(ladder?.season).toBe(2029);
        expect(geiRamp(ladder!.steps, 5)).toMatchObject({ pctl: 50, ramp_class: null });
        expect(geiRamp(ladder!.steps, 10).ramp_class?.trim()).toBe('hulk-bg-level-9');
    });

    test('a damaged season cannot silently trigger the small-season fallback', async () => {
        reply(finals, { next: 'more' });
        reply([...finals, finals[0]]);
        reply([{ ...finals[0], completed: false }]);
        reply([{ ...finals[0], gei: 'unknown' }]);
        for (let i = 0; i < 4; i++) await expect(retrieveGeiLadder('mbb', 2030)).rejects.toThrow(/invalid rows/);
        expect(read).toHaveBeenCalledTimes(4);
    });
});
