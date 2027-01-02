import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { trendBox, trendFitPoints, trendPoint } from '../src/utils/trendSeries';

const CHART = readFileSync(new URL('../src/components/charts/TrendsChart.svelte', import.meta.url), 'utf8');

describe('a missing season value is a gap, and zero is a value', () => {
    test('trendPoint', () => {
        for (const missing of [null, undefined, '', ' ', 'NA', NaN, Infinity]) expect(trendPoint(missing, false)).toBeNull();
        expect(trendPoint(0, false)).toBe(0);
        expect(trendPoint('0', true)).toBe(0);
        expect(trendPoint('-0.25', false)).toBe(-0.25);
        expect(trendPoint(0.5, true)).toBe(50);
    });

    test('a box needs all five values, and may hold zeros', () => {
        const full = { min: -0.25, q1: 0, median: 0.125, q3: 0.25, max: 0.5 };
        expect(trendBox(full, true)).toEqual({ min: -25, q1: 0, median: 12.5, mean: 12.5, q3: 25, max: 50, whiskerMax: 50, whiskerMin: -25 });
        for (const k of Object.keys(full)) expect(trendBox({ ...full, [k]: null }, false)).toBeNull();
        expect(trendBox(undefined, false)).toBeNull();
    });

    test('the trend line is fitted without the missing seasons', () => {
        expect(trendFitPoints([{ x: 2022, y: 0 }, { x: 2023, y: null }, { x: 2024, y: 0.1 }])).toEqual([[2022, 0], [2024, 0.1]]);
    });

    test('the chart has no fallback to zero left', () => {
        expect(CHART).not.toMatch(/\|\| 0\b|\?\? 0\b/);
    });
});
