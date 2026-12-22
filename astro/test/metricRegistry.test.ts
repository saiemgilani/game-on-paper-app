import { expect, expectTypeOf, test } from 'vitest';
import {
    METRICS, resolveMetric, type MetricFamily, type MetricFormat, type MetricPhase,
    type MetricQualifier, type MetricSide, type Polarity,
} from '../src/resources/metricRegistry';

// The producer supplies this catalog. A new category or display format needs a review
// of how the app groups, filters and displays it before changing the contract here.
test('the locked registry uses the app’s supported families, formats and qualifiers', () => {
    const families = ['efficiency', 'explosiveness', 'volume', 'tendency', 'situational', 'drive', 'adjusted'] as const;
    const formats = ['num2', 'num1', 'pct1', 'int'] as const;
    const qualifiers = ['dropbacks', 'carries', 'targets', null] as const;
    expectTypeOf<MetricFamily>().toEqualTypeOf<typeof families[number]>();
    expectTypeOf<MetricFormat>().toEqualTypeOf<typeof formats[number]>();
    expectTypeOf<MetricQualifier>().toEqualTypeOf<typeof qualifiers[number]>();
    const entries = Object.values(METRICS);
    expect(new Set(entries.map(m => m.family))).toEqual(new Set(families));
    expect(new Set(entries.map(m => m.format))).toEqual(new Set(formats));
    expect(new Set(entries.map(m => m.qualifier))).toEqual(new Set(qualifiers));
});

test('phase and side resolution preserves the base metric and applies the correct polarity', () => {
    const phases = ['pass', 'rush'] as const;
    expectTypeOf<MetricPhase>().toEqualTypeOf<typeof phases[number]>();
    expectTypeOf<MetricSide>().toEqualTypeOf<'off' | 'def' | 'margin'>();
    expectTypeOf<Polarity>().toEqualTypeOf<'higher' | 'lower'>();
    const opposite: Record<Polarity, Polarity> = { higher: 'lower', lower: 'higher' };
    for (const [key, entry] of Object.entries(METRICS)) {
        const expected: Record<MetricSide, Polarity> = { off: entry.polarity, def: opposite[entry.polarity], margin: 'higher' };
        for (const [side, polarity] of Object.entries(expected)) {
            for (const phase of phases) {
                const column = `${key}_${side}_${phase}`;
                expect(resolveMetric(column), column).toMatchObject({
                    key, side, phase, polarity, family: entry.family, format: entry.format, qualifier: entry.qualifier,
                });
            }
        }
    }
});
