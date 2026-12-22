import { expect, test } from 'vitest';
import { coverage } from '../scripts/lib/evidence-coverage.mjs';

test('a partial publish verifies new revisions and reports missing registry keys separately', () => {
    const entry = { commit: 'new', generated_at: 'today', manifestDigest: 'inputs' };
    const run = { commit: 'new', previewFlags: ['a', 'b', 'c'], flags: { a: entry } };
    const index = { ...run, flags: { a: entry, b: { ...entry, commit: 'old' } } };
    expect(coverage(index, run, 'new')).toEqual({ missing: ['c'], mismatched: [] });
    expect(coverage({ ...index, flags: { a: index.flags.b } }, run, 'new').mismatched).toEqual(['a']);
    expect(() => coverage(index, run, 'old')).toThrow('revision');
});
