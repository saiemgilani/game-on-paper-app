import { describe, expect, test } from 'vitest';
import {
    automatedState, expectedSeason, gradeRead, gradeVitals, median, prsFromSubjects, testCoverage, verdictDigest, worst,
} from '../scripts/lib/flag-evidence-checks.mjs';

// The nightly flag evidence job's verdict rules (scripts/flag-evidence.mjs); thresholds are the owner's Q3 answers.

const dec = new Date('2026-12-03T12:00:00Z');
const jun = new Date('2026-06-15T12:00:00Z');

describe('flag evidence checks', () => {
    test('expected season follows each sport\'s calendar', () => {
        expect(expectedSeason('cfb', dec)).toBe(2026);
        expect(expectedSeason('nfl', jun)).toBe(2025);
        expect(expectedSeason('nba_stats', dec)).toBe(2027);
        expect(expectedSeason('mbb', jun)).toBe(2026);
        expect(expectedSeason('wnba_stats', dec)).toBe(2026);
        expect(expectedSeason('wnba', new Date('2026-03-01T00:00:00Z'))).toBe(2025);
    });

    test('E1: a failed read or an empty table fails; a lag warns; current passes', () => {
        expect(gradeRead('cfb', { status: 404, rows: false }, dec).status).toBe('fail');
        expect(gradeRead('cfb', { status: 0, rows: false }, dec).status).toBe('fail');
        expect(gradeRead('cfb', { status: 200, rows: false }, dec).status).toBe('fail');
        expect(gradeRead('cfb', { status: 200, rows: true, newest: 2026 }, dec).status).toBe('pass');
        expect(gradeRead('mbb', { status: 200, rows: true, newest: 2026 }, dec)).toMatchObject({ status: 'warn' });
        expect(gradeRead('mbb', { status: 200, rows: true, newest: 2026 }, dec).reason).toMatch(/caveat/);
        expect(gradeRead('nba', { status: 200, rows: true }, dec).status).toBe('pass');
    });

    test('E3: the spec\'s CLS and LCP lines, and a missing number fails', () => {
        expect(gradeVitals(0.05, 2500)).toBe('pass');
        expect(gradeVitals(0.051, 2500)).toBe('warn');
        expect(gradeVitals(0.1, 4000)).toBe('warn');
        expect(gradeVitals(0.0, 4001)).toBe('fail');
        expect(gradeVitals(0.11, 1000)).toBe('fail');
        expect(gradeVitals(null, 1000)).toBe('fail');
        expect(gradeVitals(0.01, Number.NaN)).toBe('fail');
    });

    test('worst and median', () => {
        expect(worst([])).toBe('n/a');
        expect(worst(['pass', 'n/a', 'warn'])).toBe('warn');
        expect(worst(['warn', 'fail', 'pass'])).toBe('fail');
        expect(median([3, 1, 2])).toBe(2);
        expect(median([4, 1, null as unknown as number, 3, 2])).toBe(2.5);
        expect(median([])).toBeNull();
    });

    test('E4: a test covers a flag only when it names it and turns flags on', () => {
        const files = [
            { path: 'a.test.ts', text: `render({ locals: { flagOverrides: { 'game-flow': true } } })` },
            { path: 'b.test.ts', text: `expect(FLAGS['game-flow']).toBe('preview')` },
            { path: 'c.test.ts', text: `render({ locals: { preview: true } }); // 'game-flowx'` },
        ];
        expect(testCoverage('game-flow', files)).toEqual({ covering: ['a.test.ts'], naming: ['a.test.ts', 'b.test.ts'] });
    });

    test('E6: PR numbers come from squash subjects only', () => {
        expect(prsFromSubjects(['feat(x): a (#613)', 'fix: b (#12) (#40)', 'chore: no pr', 'feat: c (#613)'])).toEqual([40, 613]);
    });

    test('state: missing checks or shots are incomplete; a blocking fail is failing', () => {
        const ok = { E1: { status: 'pass' }, E2: { status: 'pass' }, E3: { status: 'warn' }, E4: { status: 'warn' } };
        expect(automatedState(ok, true)).toBe('passing');
        expect(automatedState(ok, false)).toBe('incomplete');
        expect(automatedState({ ...ok, E2: {} }, true)).toBe('incomplete');
        expect(automatedState({ ...ok, E1: { status: 'fail' } }, true)).toBe('failing');
        expect(automatedState({ ...ok, E1: { status: 'n/a' } }, true)).toBe('passing');
    });

    test('digest: statuses, PRs, note and gates move it; raw numbers do not', () => {
        const a = { E1: { status: 'pass', reason: 'x' }, E3: { status: 'pass', routes: [{ cls: 0.01 }] } };
        const b = { E3: { status: 'pass', routes: [{ cls: 0.012 }] }, E1: { status: 'pass', reason: 'y' } };
        const d = verdictDigest(a, [2, 1]);
        expect(verdictDigest(b, [1, 2, 2])).toBe(d);
        expect(verdictDigest({ ...a, E3: { status: 'warn' } }, [1, 2])).not.toBe(d);
        expect(verdictDigest(a, [1, 2, 3])).not.toBe(d);
        expect(verdictDigest(a, [1, 2], 'rev2')).not.toBe(d);
        expect(verdictDigest(a, [1, 2], null, { 'm-luck-review': 'cleared' })).not.toBe(d);
    });
});
