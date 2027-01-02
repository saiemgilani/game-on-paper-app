// ACC-2026-0628 (inside 'bball-gei'): a basketball season's GEI ladder, on sdv-db's own rows (test/fixtures/best-games-*.json.gz:
// the whole WNBA 2025 and men's college 2026 `game_excitement`). The producer's own percentile (`gei_pct`) is the oracle.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const read = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => read(...a) }));

import { LADDER_MIN_GAMES, geiSteps, retrieveGeiLadder } from '../src/resources/geiLadder';
import { BASKETBALL } from '../src/basketball/config';
import { geiRamp } from '../src/utils/geiRamp';

type Row = { gei: number; gei_pct: number };
const season = (name: string): Row[] => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/best-games-${name}.json.gz`, import.meta.url))).toString()).game_excitement;
const wnba = season('wnba-2025'), mbb = season('mbb-2026');

beforeEach(() => read.mockReset());

describe('geiSteps', () => {
    test.each([['wnba 2025', wnba], ['mbb 2026', mbb]])("%s: 99 ascending steps, and every game sits within a point or so of the producer's percentile", (_name, rows) => {
        const steps = geiSteps(rows.map((r) => r.gei))!;
        expect(steps).toHaveLength(99);
        expect(steps.map((s) => s.GEI)).toEqual([...steps.map((s) => s.GEI)].sort((a, b) => a - b));
        const off = rows.map((r) => Math.abs(geiRamp(steps, r.gei).pctl! - 100 * r.gei_pct));
        expect(Math.max(...off)).toBeLessThan(1.5);
        // the season's best and dullest games take the two ends of the ramp
        const byGei = [...rows].sort((a, b) => b.gei - a.gei);
        expect(geiRamp(steps, byGei[0].gei).ramp_class).toBe(' hulk-bg-level-9');
        expect(geiRamp(steps, byGei[byGei.length - 1].gei).ramp_class).toBe(' hulk-bg-level-0');
    });
    test('too few games is no ladder; a null index is not a game', () => {
        const gei = wnba.map((r) => r.gei);
        expect(geiSteps(gei.slice(0, LADDER_MIN_GAMES - 1))).toBeNull();
        expect(geiSteps([...gei.slice(0, LADDER_MIN_GAMES - 1), null, undefined, Number.NaN])).toBeNull();
        expect(geiSteps(gei.slice(0, LADDER_MIN_GAMES))).toHaveLength(99);
        expect(geiSteps([...gei, null])).toEqual(geiSteps(gei));
    });
});

describe('retrieveGeiLadder', () => {
    test("the season's completed games, including the identity and completion fields", async () => {
        read.mockResolvedValueOnce(wnba);
        const ladder = await retrieveGeiLadder('wnba', 2025);
        expect(ladder).toEqual({ season: 2025, steps: geiSteps(wnba.map((r) => r.gei)) });
        expect(read).toHaveBeenCalledTimes(1);
        const [source, table, query] = read.mock.calls[0];
        expect([source, table]).toEqual([BASKETBALL.wnba.gamesSource, 'game_excitement']);
        expect(query).toMatchObject({ season: '2025', completed: 'true', select: 'game_id,season,completed,gei' });
    });
    test("early in a season last season's games are the ladder, and it says so; neither: null", async () => {
        read.mockResolvedValueOnce(wnba.slice(0, 40)).mockResolvedValueOnce(wnba);
        expect((await retrieveGeiLadder('wnba', 2026))?.season).toBe(2025);
        expect(read.mock.calls.map((c) => c[2].season)).toEqual(['2026', '2025']);
        read.mockResolvedValue([]);
        expect(await retrieveGeiLadder('wnba', 1997)).toBeNull();
    });
    test('a failed read or a truncated one throws, never a ladder of part of a season', async () => {
        read.mockRejectedValueOnce(new Error('down'));
        await expect(retrieveGeiLadder('mbb', 2026)).rejects.toThrow('down');
        read.mockResolvedValueOnce(Array.from({ length: 50000 }, (_, i) => mbb[i % mbb.length]));
        await expect(retrieveGeiLadder('mbb', 2026)).rejects.toThrow(/cap/);
    });
});
