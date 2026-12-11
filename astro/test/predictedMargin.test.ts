import { describe, expect, test } from 'vitest';
import { NFL_PREGAME_PREDICTION, calculatePredictedPointMargin, calculatePredictedWinProb } from '../src/resources/sdv';
import { calculateNormCdf } from '../src/utils/misc';

describe('calculatePredictedPointMargin', () => {
    test('projects CFB games from the CFB-fitted constants', () => {
        const m = calculatePredictedPointMargin(0.05, 0.2, false, 'cfb');
        expect(m).not.toBeNull();
        expect(m!).toBeGreaterThan(0);
        expect(calculatePredictedWinProb(m)).toBeGreaterThan(0.5);
    });

    test('defaults to CFB so existing callers keep their projection', () => {
        expect(calculatePredictedPointMargin(0.05, 0.2, false)).toBe(calculatePredictedPointMargin(0.05, 0.2, false, 'cfb'));
    });

    test('gives the NFL no projection without games played (callers outside nfl-pregame-projection)', () => {
        const m = calculatePredictedPointMargin(0.05, 0.2, false, 'nfl');
        expect(m).toBeNull();
        expect(calculatePredictedWinProb(m, 'nfl')).toBeNull();
        expect(calculatePredictedPointMargin(0.05, 0.2, false, 'nfl', null)).toBeNull();
    });

    test('gives the NFL no projection before both teams have four games', () => {
        expect(calculatePredictedPointMargin(0.05, 0.2, false, 'nfl', 3)).toBeNull();
        expect(calculatePredictedPointMargin(0.05, 0.2, false, 'nfl', Number.NaN)).toBeNull();
    });

    test('projects the NFL with the slope of the weaker rating\'s games bucket', () => {
        const { slope_by_games: buckets, hfa_points, margin_sd } = NFL_PREGAME_PREDICTION;
        // the fit, written out (sportsdataverse-py#1616 pregame_constants.json), so a mistyped constant fails here
        expect(buckets).toEqual([[4, 5, 17.9739], [6, 8, 22.5217], [9, 99, 29.541]]);
        expect([hfa_points, margin_sd]).toEqual([2.1231, 12.7683]);
        for (const [lo, hi, slope] of buckets) {
            for (const g of [lo, Math.min(hi, 18)]) {
                expect(calculatePredictedPointMargin(0.05, 0.2, false, 'nfl', g)).toBeCloseTo(slope * 0.15 + hfa_points, 10);
                expect(calculatePredictedPointMargin(0.05, 0.2, true, 'nfl', g)).toBeCloseTo(slope * 0.15, 10);
            }
        }
        // the buckets cover every count from the first on, in order, with no gap
        for (let i = 1; i < buckets.length; i++) expect(buckets[i][0]).toBe(buckets[i - 1][1] + 1);
        const m = calculatePredictedPointMargin(0.05, 0.2, false, 'nfl', 10)!;
        expect(calculatePredictedWinProb(m, 'nfl')).toBeCloseTo(calculateNormCdf(m, 0, margin_sd), 12);
        expect(calculatePredictedWinProb(m, 'nfl')).not.toBeCloseTo(calculatePredictedWinProb(m, 'cfb')!, 6);
    });
});
