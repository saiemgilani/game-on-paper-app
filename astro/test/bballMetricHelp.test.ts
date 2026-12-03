// astro/test/bballMetricHelp.test.ts
// The basketball leaderboards' column help maps each column key to a basketball glossary entry, never a football one
// of the same name, and leaves only the counting columns without one (a new column has to choose).
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { generateGlossaryItems } from '../src/resources/glossary';
import { BASKETBALL_METRIC_GLOSSARY_TERMS, metricHelp } from '../src/utils/metricHelp';

const basketball = [...generateGlossaryItems(true).values()].flat().filter((t) => t.sports?.includes('basketball'));
// every column the boards define (utils/leaderboards.ts C(...) and pctCol(...))
const KEYS = [...new Set([...readFileSync(new URL('../src/utils/leaderboards.ts', import.meta.url), 'utf8').matchAll(/\b(?:C|pctCol)\('([a-z0-9_]+)'/g)].map((m) => m[1]))];
// counts, not metrics: the glossary has nothing to say about them
const COUNTING = ['attempts', 'games', 'gp', 'min', 'minutes', 'pts', 'wins'];

describe('the basketball column map', () => {
    test('every term it names is a basketball glossary entry', () => {
        for (const [, name] of BASKETBALL_METRIC_GLOSSARY_TERMS) expect(basketball.some((t) => t.term === name), name).toBe(true);
    });
    test('every board column has an entry, or is a counting column', () => {
        expect(KEYS.length).toBeGreaterThan(40);
        const missing = KEYS.filter((k) => !metricHelp(k, 'basketball'));
        expect(missing.sort()).toEqual(COUNTING);
    });
    test("a basketball key resolves to the basketball entry; football's help is unchanged", () => {
        expect(metricHelp('poe', 'basketball')?.term).toBe('Points over expected (POE)');
        expect(metricHelp('poe')).toBeNull();
        // held back while the basketball leagues are in preview: the popover shows, with no link until the page has it
        expect(metricHelp('poe', 'basketball')?.href).toBeNull();
        expect(metricHelp('EPAplay')?.href).toMatch(/^\/glossary\/#/);
    });
});
