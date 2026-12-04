import { describe, expect, test } from 'vitest';
import { MAX_STEP, shadeBlock, shrunkEpaPerTarget, stepFill, targetEpaBase, targetEpaStep } from '../src/utils/targetEpaShade';

// Alabama's 2025 receivers, from espn_cfb_usage_players (usage_players_2025.parquet, the 2026-12-04 rebuild):
// [name, targets, target_epa, the step worked by hand from (target_epa + 8 * 0.30) / (targets + 8) - 0.30]
const ALABAMA_2025: [string, number, number, number][] = [
    ['Germie Bernard', 102, 42.462035, 1], // 0.4078 - 0.30 = 0.108
    ['Ryan Coleman-Williams', 71, 24.436733, 0], // 0.3397 - 0.30 = 0.040
    ['Isaiah Horton', 57, 45.550483, 4], // 0.7377 - 0.30 = 0.438, capped at 4
    ['Cole Adams', 7, 5.412198, 2], // 0.5208 - 0.30 = 0.221: 0.77 a target raw, pulled down by his 7 targets
    ['Marshall Pritchett', 10, -1.322623, -2], // 0.0599 - 0.30 = -0.240
];

describe('targetEpaStep', () => {
    test.each(ALABAMA_2025)('%s: %i targets, %f target EPA -> step %i', (_, targets, targetEpa, step) => {
        expect(targetEpaStep(targetEpa, targets, 'cfb')).toBe(step);
    });

    test('few targets are pulled toward the league figure: one 2-EPA catch is a step, not the deepest green', () => {
        expect(shrunkEpaPerTarget(2, 1, 0.3)).toBeCloseTo((2 + 2.4) / 9, 10);
        expect(targetEpaStep(2, 1, 'cfb')).toBe(1);
        expect(targetEpaStep(2 * 40, 40, 'cfb')).toBe(MAX_STEP);
    });

    test('exactly on a step boundary counts the step', () => {
        // shrunk 0.40 against 0.30: (t + 2.4) / (t_n + 8) = 0.4 with 12 targets -> target_epa 5.6
        expect(targetEpaStep(5.6, 12, 'cfb')).toBe(1);
        // shrunk 0.70: 0.70 - 0.30 is 0.39999999999999997 in floating point, still four steps
        expect(targetEpaStep(11.6, 12, 'cfb')).toBe(4);
    });

    test('null without a value, without targets, or without a league figure', () => {
        expect(targetEpaStep(null, 10, 'cfb')).toBeNull();
        expect(targetEpaStep(undefined, 10, 'cfb')).toBeNull();
        expect(targetEpaStep(Number.NaN, 10, 'cfb')).toBeNull();
        expect(targetEpaStep(3, 0, 'cfb')).toBeNull();
        expect(targetEpaStep(3, 10, 'nfl')).toBeNull();
        expect(targetEpaBase('nfl')).toBeNull();
        expect(targetEpaBase(undefined)).toBeNull();
    });
});

describe('shadeBlock', () => {
    test('a season whose named targets are mostly catches is not shaded, whatever its coverage', () => {
        for (const year of [2004, 2008, 2021, 2022, 2023, 2024]) expect(shadeBlock('cfb', year, 524, 524)).toBe('season');
        expect(shadeBlock('cfb', 2020, 524, 524)).toBeNull();
        expect(shadeBlock('cfb', 2025, 524, 524)).toBeNull();
        // another league's list is its own
        expect(shadeBlock('nfl', 2024, 10, 10)).toBeNull();
    });

    test('a box naming a receiver on under 80% of targets is not shaded', () => {
        // Alabama 2025: the season names 489 of 524 (0.933); week 9 (401752751) names 29 of 43 (0.674)
        expect(shadeBlock('cfb', 2025, 489, 524)).toBeNull();
        expect(shadeBlock('cfb', 2025, 29, 43)).toBe('named');
        expect(shadeBlock('cfb', 2025, 80, 100)).toBeNull();
        expect(shadeBlock('cfb', 2025, 0, 0)).toBe('named');
        // no year (a payload without one): only the box's own coverage decides
        expect(shadeBlock('cfb', undefined, 489, 524)).toBeNull();
    });
});

describe('stepFill', () => {
    test('green above, purple below, deeper with the step; the middle keeps the neutral fill', () => {
        expect(stepFill(0)).toBeNull();
        expect(stepFill(null)).toBeNull();
        expect(stepFill(1)).toEqual({ cls: 'hulk-text-green', opacity: 0.35 });
        expect(stepFill(4)!.opacity).toBeCloseTo(0.8, 10);
        expect(stepFill(-2)).toEqual({ cls: 'hulk-text-purple', opacity: 0.5 });
    });
});
