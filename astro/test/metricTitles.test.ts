import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import titles from './fixtures/metric-titles.json';
import invertSort from './fixtures/metric-invert-sort.json';
import { generateTeamMetricTitle, shouldInvertSortForMetric } from '../src/utils/misc';
import { REGISTRY_WANTS_LOW, chartTitle, emptyChartMessage, lowerIsBetter, metricRail, metricTitle } from '../src/utils/chartBuilder';

// F13 T2: both fixtures were cut from main (de25aa6a) before any change -- every column in
// SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS, SDV_TEAM_METRIC_CATEGORIES.* and SDV_PLAYER_METRIC_CATEGORIES.*
// through generateTeamMetricTitle, and every (category, column) pair through shouldInvertSortForMetric.
const TITLES = titles as Record<string, string>;
const INVERT = invertSort as Record<string, Record<string, boolean>>;
const COLUMNS = Object.keys(TITLES);

// Flag on: the ONLY titles the registry changes. Each one was a raw key, a "Rushs" or a short form.
const REGISTRY_TITLES: Record<string, string> = {
    catchpct: 'Catch %',
    comp: 'Catches',
    dropbacks: 'Dropbacks',
    neutral_pass_oe_off: 'Off Neutral Pass Rate Over Expected',
    neutral_pass_rate_off: 'Off Neutral Pass Rate',
    neutral_xpass_rate_off: 'Off Neutral Expected Pass Rate',
    pass_oe_off: 'Off Pass Rate Over Expected',
    pass_rate_off: 'Off Pass Rate',
    plays_def_rush: 'Def Total Rushes',
    plays_off_rush: 'Off Total Rushes',
    playsdrive_def_rush: 'Def Rushes/Drive',
    playsdrive_off_rush: 'Off Rushes/Drive',
    playsgame_def_rush: 'Def Rushes/Game',
    playsgame_off_rush: 'Off Rushes/Game',
    pts_per_opp_def: 'Def Points/Scoring Opportunity',
    pts_per_opp_margin: 'Net Points/Scoring Opportunity',
    pts_per_opp_off: 'Off Points/Scoring Opportunity',
    sack_adj_yards: 'Sack-Adjusted Yards',
    targets: 'Targets',
    xpass_rate_off: 'Off Expected Pass Rate',
    yardsdropback: 'Yards/Dropback',
};

describe("flag off ('metric-registry' not in use): byte-identical to main", () => {
    test(`generateTeamMetricTitle reproduces the fixture for all ${COLUMNS.length} columns`, () => {
        expect(Object.fromEntries(COLUMNS.map((c) => [c, generateTeamMetricTitle(c)]))).toEqual(TITLES);
        expect(Object.fromEntries(COLUMNS.map((c) => [c, metricTitle(c, false)]))).toEqual(TITLES);
    });

    test('shouldInvertSortForMetric reproduces the fixture for every (category, column) pair', () => {
        const got = Object.fromEntries(Object.keys(INVERT).map((cat) => [cat, Object.fromEntries(COLUMNS.map((c) => [c, shouldInvertSortForMetric(cat, c)]))]));
        expect(got).toEqual(INVERT);
    });

    test("the chart builder's helpers default to the legacy path", () => {
        expect(metricRail()).toEqual(metricRail(undefined, false));
        expect(metricRail().flatMap((f) => f.metrics).every(({ key, title }) => title === TITLES[key])).toBe(true);
        expect(chartTitle('plays_off_rush', 'pts_per_opp_off', 2025, false)).toBe('Off Points/Opp vs Off Total Rushs (2025)');
        expect(emptyChartMessage([], 'plays_off_rush', 'success_off', 2025)).toBe('No data for Off Total Rushs vs Off Success % in 2025.');
        expect(lowerIsBetter('start_position_off', true)).toBe(false);
    });
});

describe("flag on: the registry's labels and polarity", () => {
    test('titles change for exactly the listed columns; every other column keeps its fixture title', () => {
        const changed = Object.fromEntries(COLUMNS.map((c) => [c, metricTitle(c, true)]).filter(([c, t]) => t !== TITLES[c]));
        expect(changed).toEqual(REGISTRY_TITLES);
    });

    test('the pass_/rush_ strip no longer eats a registered pass_ metric', () => {
        expect(generateTeamMetricTitle('pass_rate_off')).toBe('Off pass_rate_off');
        expect(metricTitle('pass_rate_off', true)).toBe('Off Pass Rate');
        // a suffixed column keeps the legacy title (the builder never shows _rank)
        expect(metricTitle('EPAplay_off_rank', true)).toBe(TITLES.EPAplay_off_rank);
        // an unregistered column too
        expect(metricTitle('turnovers_off', true)).toBe(generateTeamMetricTitle('turnovers_off'));
    });

    test('start_position flips: lower is better for an offense, higher for a defense, and nothing else moves', () => {
        const changed: string[] = [];
        for (const cat of Object.keys(INVERT)) {
            for (const c of COLUMNS) if (shouldInvertSortForMetric(cat, c, REGISTRY_WANTS_LOW) !== INVERT[cat][c]) changed.push(`${cat}/${c}`);
        }
        expect(changed.sort()).toEqual(['defensive/start_position_def', 'offensive/start_position_off']);
        expect(shouldInvertSortForMetric('offensive', 'start_position_off', REGISTRY_WANTS_LOW)).toBe(true);
        expect(shouldInvertSortForMetric('defensive', 'start_position_def', REGISTRY_WANTS_LOW)).toBe(false);
        expect(lowerIsBetter('start_position_off', true, true)).toBe(true);
        expect(lowerIsBetter('start_position_def', true, true)).toBe(false);
        // the old list still holds: havoc, stuffs, 3rd-down distance, turnovers
        for (const s of ['havoc', 'play_stuffed', 'third_down_distance', 'turnovers']) {
            expect(shouldInvertSortForMetric('offensive', `${s}_off`, REGISTRY_WANTS_LOW)).toBe(true);
        }
    });

    test("the chart builder's helpers pass the flag through", () => {
        expect(chartTitle('plays_off_rush', 'pts_per_opp_off', 2025, false, true)).toBe('Off Points/Scoring Opportunity vs Off Total Rushes (2025)');
        expect(emptyChartMessage([], 'plays_off_rush', 'success_off', 2025, true)).toBe('No data for Off Total Rushes vs Off Success % in 2025.');
        const rail = metricRail(undefined, true).flatMap((f) => f.metrics);
        expect(rail.find((m) => m.key === 'playsdrive_off_rush')?.label).toBe('Off Rushes/Drive');
        expect(rail.every(({ key, label }) => label === (REGISTRY_TITLES[key] ?? TITLES[key]))).toBe(true);
    });
});

// The design review (2026-12-01 §10): the registry ships `short` and `axis` labels the builder ignored.
// The menus take `short`, the axes `axis`; where a column has neither, its full title stays.
describe("flag on: the registry's short and axis labels", () => {
    test('short labels a menu, axis labels an axis, both with the side word', () => {
        expect(metricTitle('pts_per_opp_off', true, 'short')).toBe('Off Pts/Opp');
        expect(metricTitle('pts_per_opp_off', true, 'axis')).toBe('Off Points per scoring opportunity');
        expect(metricTitle('pts_per_opp_margin', true, 'short')).toBe('Net Pts/Opp');
        expect(metricTitle('success_def', true, 'axis')).toBe('Def Success rate (%)');
        expect(metricTitle('start_position_off', true, 'short')).toBe('Off Start Pos');
    });

    test('a pass / rush column: the registry phases its short label, but its axis label is the base\'s, so the axis keeps the full title', () => {
        expect(metricTitle('EPAplay_off_pass', true, 'short')).toBe('Off EPA/DB');
        expect(metricTitle('EPAplay_off_pass', true, 'axis')).toBe(TITLES.EPAplay_off_pass);
        expect(metricTitle('success_off_rush', true, 'axis')).toBe(TITLES.success_off_rush);
    });

    test('a suffixed or unregistered column keeps its title in every variant', () => {
        for (const v of ['short', 'axis'] as const) {
            expect(metricTitle('EPAplay_off_rank', true, v)).toBe(TITLES.EPAplay_off_rank);
            expect(metricTitle('turnovers_off', true, v)).toBe(generateTeamMetricTitle('turnovers_off'));
        }
    });

    test('flag off: every variant is the fixture title, for every column', () => {
        for (const v of ['short', 'axis'] as const) {
            expect(Object.fromEntries(COLUMNS.map((c) => [c, metricTitle(c, false, v)]))).toEqual(TITLES);
        }
        expect(metricRail().flatMap((f) => f.metrics).every(({ title, label }) => title === label)).toBe(true);
    });

    test('the rail titles each menu entry by its short label and keeps the full one beside it', () => {
        const rail = metricRail(undefined, true).flatMap((f) => f.metrics);
        expect(rail.find((m) => m.key === 'pts_per_opp_off')).toEqual({ key: 'pts_per_opp_off', title: 'Off Pts/Opp', label: 'Off Points/Scoring Opportunity' });
        expect(rail.every(({ key, title }) => title === metricTitle(key, true, 'short'))).toBe(true);
        // the chart title and the table keep the full label
        expect(chartTitle('success_off', 'pts_per_opp_off', 2025, false, true)).toBe('Off Points/Scoring Opportunity vs Off Success % (2025)');
    });
});

test("misc.ts takes the registry as a parameter, never a value import: the registry ships in the builder's island only", () => {
    const imports = readFileSync(new URL('../src/utils/misc.ts', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l.includes('metricRegistry'));
    expect(imports).toEqual(['import type { ResolvedMetric } from "../resources/metricRegistry";']);
});
