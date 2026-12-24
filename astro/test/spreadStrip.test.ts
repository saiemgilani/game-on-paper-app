// ACC-2026-0499: the spread chart above a rating board behind 'bball-spread-chart'. The board render is in leaderboardsV2.test.ts.
import { describe, expect, test } from 'vitest';
import { DOT_PCT, SPREAD_MIN_ROWS, spreadStrip } from '../src/utils/spreadStrip';

const row = (name: string, value: number | null, pct: number | null = null) => ({ name, value, pct });

describe('spreadStrip', () => {
    const rows = [3, -2, 0, 1, 1, 1, 5, null, 2].map((v, i) => row(`P${i}`, v, v === null ? null : 50));
    test('one dot a value, the ends at 0 and 100, the median between', () => {
        const s = spreadStrip(rows)!;
        expect(s.dots).toHaveLength(8);
        expect([s.min, s.max, s.median]).toEqual([-2, 5, 1]);
        expect(s.medianX).toBeCloseTo((3 / 7) * 100, 6);
        expect(Math.min(...s.dots.map((d) => d.x))).toBe(0);
        expect(Math.max(...s.dots.map((d) => d.x))).toBe(100);
        expect([s.low.name, s.high.name]).toEqual(['P1', 'P6']);
    });
    test('equal values stack instead of covering each other', () => {
        const s = spreadStrip(rows)!;
        const ones = s.dots.filter((d) => d.value === 1).map((d) => d.level);
        expect(new Set(ones).size).toBe(3);
        expect(s.maxLevel).toBe(1);
    });
    test('no two dots on a level are closer than a dot is wide, whichever values sit side by side', () => {
        // 1.19 and 1.21 are a hair apart on a 0 to 100 axis but round to different 2.4% steps; the rest crowd the middle
        const values = [0, 100, 1.19, 1.21, ...Array.from({ length: 60 }, (_, i) => 50 + ((i * 37) % 60) / 6)];
        const s = spreadStrip(values.map((v, i) => row(`P${i}`, v)))!;
        expect(s.dots.map((d) => d.name)).toEqual(values.map((_, i) => `P${i}`)); // still the table's order
        for (const a of s.dots) for (const b of s.dots) if (a !== b && a.level === b.level) expect(Math.abs(a.x - b.x)).toBeGreaterThanOrEqual(DOT_PCT);
    });
    test('too few values, or all equal: no chart', () => {
        expect(spreadStrip(rows.slice(0, SPREAD_MIN_ROWS - 1))).toBeNull();
        expect(spreadStrip(Array.from({ length: 20 }, (_, i) => row(`P${i}`, 4)))).toBeNull();
    });
});
