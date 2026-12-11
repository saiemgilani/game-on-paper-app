import { describe, expect, test } from 'vitest';
import { LOW_ATTRIBUTION_SEASONS, MAX_STEP, SHRINK_TARGETS, STEP_EPA, TARGET_EPA_BASE, hasTargetEpa, shadeBlock, shrunkEpaPerTarget, stepFill, targetEpaBase, targetEpaEnabled, targetEpaFigure, targetEpaStep } from '../src/utils/targetEpaShade';

// Alabama's 2025 receivers, from espn_cfb_usage_players (usage_players_2025.parquet, the 2026-12-04 rebuild):
// [name, targets, target_epa, the step worked by hand from (target_epa + 80 * 0.302) / (targets + 80) - 0.302, 2025's
// figure, in steps of 0.05]
const ALABAMA_2025: [string, number, number, number][] = [
    ['Germie Bernard', 102, 42.462035, 1], // 0.3661 - 0.302 = 0.064
    ['Ryan Coleman-Williams', 71, 24.436733, 0], // 0.3218 - 0.302 = 0.020
    ['Isaiah Horton', 57, 45.550483, 4], // 0.5088 - 0.302 = 0.207
    ['Josh Cuevas', 53, 32.466852, 2], // 0.4258 - 0.302 = 0.124
    ['Daniel Hill', 34, 1.429449, -1], // 0.2245 - 0.302 = -0.078
    ['Cole Adams', 7, 5.412198, 0], // 0.3399 - 0.302 = 0.038: 0.77 a target raw, pulled in by his 7 targets
    ['Jaylen Mbakwe', 3, 6.73454, 1], // 0.3722 - 0.302 = 0.070: 2.24 a target raw on 3 targets is one step
    ['Marshall Pritchett', 10, -1.322623, 0], // 0.2537 - 0.302 = -0.048
];

describe('targetEpaStep', () => {
    const B2025 = targetEpaBase('cfb', 2025);
    test.each(ALABAMA_2025)('%s: %i targets, %f target EPA -> step %i', (_, targets, targetEpa, step) => {
        expect(targetEpaStep(targetEpa, targets, B2025)).toBe(step);
    });

    test('the fitted constants: 80 targets weigh as much as the league figure, a step is 0.05', () => {
        expect([SHRINK_TARGETS, STEP_EPA, MAX_STEP]).toEqual([80, 0.05, 4]);
    });

    test('few targets are pulled toward the league figure: one 2-EPA catch is no step, 40 of them the deepest', () => {
        expect(shrunkEpaPerTarget(2, 1, 0.3)).toBeCloseTo((2 + 24) / 81, 10);
        expect(targetEpaStep(2, 1, 0.3)).toBe(0);
        expect(targetEpaStep(2 * 40, 40, 0.3)).toBe(MAX_STEP);
        expect(targetEpaStep(-2 * 40, 40, 0.3)).toBe(-MAX_STEP);
    });

    test('exactly on a step boundary counts the step', () => {
        // shrunk 0.35 against 0.30: (t + 24) / (20 + 80) = 0.35 -> target_epa 11; 0.35 - 0.30 is 0.04999999999999999
        expect(targetEpaStep(11, 20, 0.3)).toBe(1);
        // shrunk 0.50: four steps
        expect(targetEpaStep(26, 20, 0.3)).toBe(4);
    });

    test('null without a value, without targets, or without a league figure', () => {
        expect(targetEpaStep(null, 10, 0.3)).toBeNull();
        expect(targetEpaStep(undefined, 10, 0.3)).toBeNull();
        expect(targetEpaStep(Number.NaN, 10, 0.3)).toBeNull();
        expect(targetEpaStep(3, 0, 0.3)).toBeNull();
        expect(targetEpaStep(3, 10, null)).toBeNull();
    });
});

describe('targetEpaFigure', () => {
    test('names the season the figure was measured in: its own, or the last measured for a later season', () => {
        expect(targetEpaFigure('cfb', 2019)).toEqual({ base: 0.403, season: 2019 });
        expect(targetEpaFigure('cfb', 2026)).toEqual({ base: 0.302, season: 2025 });
        expect(targetEpaFigure('cfb', 2024)).toBeNull();
    });
});

describe('targetEpaBase', () => {
    test("each season's own figure: 2019 0.403 against 2025's 0.302, so 2019 is not all green", () => {
        expect(targetEpaBase('cfb', 2019)).toBe(0.403);
        expect(targetEpaBase('cfb', 2025)).toBe(0.302);
        // a 2019 receiver at 0.45 over 60 targets is neutral against 2019's figure, a step green against 2025's
        expect(targetEpaStep(0.45 * 60, 60, targetEpaBase('cfb', 2019))).toBe(0);
        expect(targetEpaStep(0.45 * 60, 60, targetEpaBase('cfb', 2025))).toBe(1);
    });

    test("a season after the last measured takes that one's; none for a low-attribution or earlier season", () => {
        expect(targetEpaBase('cfb', 2026)).toBe(0.302);
        for (const year of [2004, 2008, 2021, 2022, 2023, 2024, 2003]) expect(targetEpaBase('cfb', year), String(year)).toBeNull();
    });

    test('none without a league figure or a season', () => {
        expect(targetEpaBase(undefined, 2025)).toBeNull();
        expect(targetEpaBase('cfb', undefined)).toBeNull();
        expect(hasTargetEpa('cfb')).toBe(true);
        expect(hasTargetEpa('nfl')).toBe(true);
        expect(hasTargetEpa('nba')).toBe(false);
        expect(hasTargetEpa(undefined)).toBe(false);
    });
});

describe('shadeBlock', () => {
    test('a season whose named targets are mostly catches is not shaded, whatever its coverage', () => {
        for (const year of [2004, 2008, 2021, 2022, 2023, 2024]) expect(shadeBlock('cfb', year, 524, 524)).toBe('season');
        expect(shadeBlock('cfb', 2020, 524, 524)).toBeNull();
        expect(shadeBlock('cfb', 2025, 524, 524)).toBeNull();
        // another league's list is its own
        expect(shadeBlock('nfl', 2024, 10, 10)).toBeNull();
        expect(shadeBlock('cfb', 2006, 10, 10)).toBeNull();
        for (const year of [2002, 2005, 2007]) expect(shadeBlock('nfl', year, 10, 10)).toBe('season');
        expect(shadeBlock('nfl', 2008, 10, 10)).toBeNull();
    });

    test('a box with a targeted receiver missing his target EPA is not shaded: a neutral arc would read as average', () => {
        expect(shadeBlock('cfb', 2025, 489, 524, true, true)).toBe('missing');
        // the season's own block still names the season; missing comes before the count
        expect(shadeBlock('cfb', 2024, 489, 524, true, true)).toBe('season');
        expect(shadeBlock('cfb', 2025, 43, 43, false, true)).toBe('missing');
    });

    test("a box without the team's target count is not shaded: its named share would read 100%", () => {
        expect(shadeBlock('cfb', 2025, 43, 43, false)).toBe('total');
        expect(shadeBlock('cfb', 2025, 43, 43, true)).toBeNull();
        // the season's own block still names the season
        expect(shadeBlock('cfb', 2024, 43, 43, false)).toBe('season');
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
        // the house ramp's steps: hulk-bg-level-6..9 are the end colour at 25 / 50 / 75 / 100%
        expect(stepFill(1)).toEqual({ cls: 'hulk-text-green', opacity: 0.25 });
        expect(stepFill(4)).toEqual({ cls: 'hulk-text-green', opacity: 1 });
        expect(stepFill(-2)).toEqual({ cls: 'hulk-text-purple', opacity: 0.5 });
        expect(stepFill(-3)).toEqual({ cls: 'hulk-text-purple', opacity: 0.75 });
    });
});

// espn_nfl_pbp, 2026-12-04 rebuild, measured by python/tools/target_epa_base.py
describe('the nfl figures', () => {
    test("an nfl page takes the nfl season's figure; cfb keeps its own", () => {
        expect(targetEpaFigure('nfl', 2025)).toEqual({ base: 0.176, season: 2025 });
        expect(targetEpaFigure('nfl', 2009)).toEqual({ base: 0.130, season: 2009 });
        expect(targetEpaFigure('nfl', 2026)).toEqual({ base: 0.176, season: 2025 });
        expect(targetEpaFigure('cfb', 2025)).toEqual({ base: 0.302, season: 2025 });
        expect(targetEpaFigure('cfb', 2019)).toEqual({ base: 0.403, season: 2019 });
        // the same receiver line shades by his own league's figure
        expect(targetEpaStep(30, 100, targetEpaBase('nfl', 2025))).toBe(1); // (30 + 80 * 0.176) / 180 - 0.176 = 0.069
        expect(targetEpaStep(30, 100, targetEpaBase('cfb', 2025))).toBe(0); // (30 + 80 * 0.302) / 180 - 0.302 = -0.001
    });

    test('none before 2008, whose play-by-play names a receiver only on catches; 2008 has its own', () => {
        for (const year of [2002, 2005, 2007]) expect(targetEpaFigure('nfl', year), String(year)).toBeNull();
        expect(targetEpaFigure('nfl', 2008)).toEqual({ base: 0.125, season: 2008 });
    });

    test('adding nfl leaves every cfb figure and low-attribution season as it was', () => {
        expect(TARGET_EPA_BASE.cfb).toEqual({
            2005: 0.436, 2006: 0.382, 2007: 0.355, 2009: 0.400, 2010: 0.416, 2011: 0.379, 2012: 0.355, 2013: 0.371,
            2014: 0.372, 2015: 0.376, 2016: 0.397, 2017: 0.388, 2018: 0.405, 2019: 0.403, 2020: 0.420, 2025: 0.302,
        });
        expect(LOW_ATTRIBUTION_SEASONS.cfb).toEqual([2004, 2008, 2021, 2022, 2023, 2024]);
    });
});

describe('targetEpaEnabled', () => {
    const anonymous = undefined;
    const preview = { preview: true };
    test("cfb follows 'target-tree-epa' alone; nfl also needs 'target-tree-epa-nfl', on since 2026-12-10", () => {
        expect(targetEpaEnabled('cfb', anonymous)).toBe(true);
        expect(targetEpaEnabled('nfl', anonymous)).toBe(true);
        expect(targetEpaEnabled('nfl', preview)).toBe(true);
        expect(targetEpaEnabled('cfb', preview)).toBe(true);
    });

    test("either flag off turns nfl off; 'target-tree-epa' off turns cfb off; a league with no figures never colours", () => {
        expect(targetEpaEnabled('nfl', { preview: true, flagOverrides: { 'target-tree-epa': false } })).toBe(false);
        expect(targetEpaEnabled('nfl', { preview: true, flagOverrides: { 'target-tree-epa-nfl': false } })).toBe(false);
        expect(targetEpaEnabled('nfl', { flagOverrides: { 'target-tree-epa': false } })).toBe(false);
        expect(targetEpaEnabled('nfl', { flagOverrides: { 'target-tree-epa-nfl': false } })).toBe(false);
        expect(targetEpaEnabled('cfb', { flagOverrides: { 'target-tree-epa': false } })).toBe(false);
        expect(targetEpaEnabled('nba', preview)).toBe(false);
        expect(targetEpaEnabled(undefined, preview)).toBe(false);
    });
});
