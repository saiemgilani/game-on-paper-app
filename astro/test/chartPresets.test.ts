/** The chart builder's ready-made charts ('chart-presets'), on the real 2026 college and 2025 NFL rows the builder's own tests read. */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { builderTeamAxis, isPlusBuilderMetric, lowerIsBetter } from '../src/utils/chartBuilder';
import { CHART_PRESETS, chartSentence, isPlusPreset, presetUrl } from '../src/utils/chartPresets';

const rows = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString());
const cfb = rows('team-summaries-cfb-2026-builder.json').data as Record<string, number | null>[];
const plot = (list: Record<string, number | null>[], x: string, y: string) => list.map((r) => ({ x: r[x], y: r[y] }));

describe('chart presets', () => {
    test('every one is two free stats the builder plots, and none repeats', () => {
        for (const p of CHART_PRESETS) for (const m of [p.x, p.y]) {
            expect(builderTeamAxis(m, ''), m).toBe(m);
            expect(isPlusBuilderMetric(m), m).toBe(false);
        }
        expect(new Set(CHART_PRESETS.map((p) => `${p.x} ${p.y}`)).size).toBe(CHART_PRESETS.length);
        expect(new Set(CHART_PRESETS.map((p) => p.label)).size).toBe(CHART_PRESETS.length);
    });
    test('two of them are Plus as a pair, whichever way round', () => {
        expect(CHART_PRESETS.filter((p) => p.plus).map((p) => p.label)).toEqual(['Pace and efficiency', 'Moving the ball and finishing']);
        for (const p of CHART_PRESETS) { expect(isPlusPreset(p.x, p.y), p.label).toBe(!!p.plus); expect(isPlusPreset(p.y, p.x), p.label).toBe(!!p.plus); }
        expect(isPlusPreset(null, undefined)).toBe(false);
        const [a, b] = CHART_PRESETS.filter((p) => p.plus);
        expect(isPlusPreset(a.x, b.y)).toBe(false);
    });
    test('links keep the league and season', () => {
        expect(presetUrl('nfl', 2025, CHART_PRESETS[0])).toBe('/nfl/charts/builder?season=2025&x=adj_off_epa&y=adj_def_epa');
    });
    test('the sentence names no count, which the builder\'s filters would change', () => {
        const points = plot(cfb, 'red_zone_success_off_pass', 'success_off');
        expect(chartSentence('cfb', 2026, 'red_zone_success_off_pass', 'success_off', points, true))
            .toBe('Each logo is an FBS team in 2026. Off Pass Red Zone SR% gets better to the right, and Off Success % gets better toward the top.');
        expect(chartSentence('cfb', 2026, 'x', 'y', [{ x: null, y: 1 }])).toBeNull();
    });
    test('a low-is-better stat is flipped by the builder, so it reads better too, and a style stat only goes up', () => {
        expect(lowerIsBetter('adj_def_epa', true, true)).toBe(true);
        const s = chartSentence('nfl', 2025, 'passrate_off', 'adj_def_epa', [{ x: 1, y: 1 }], true);
        expect(s).toBe('Each logo is an NFL team in 2025. Off Pass % goes up to the right, and Def Adj EPA/Play gets better toward the top.');
    });
});
