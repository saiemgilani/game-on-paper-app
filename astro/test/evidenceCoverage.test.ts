import { expect, test } from 'vitest';
import { coverage, mergePreviewIndex } from '../scripts/lib/evidence-coverage.mjs';

test('a partial publish verifies new revisions and reports missing registry keys separately', () => {
    const entry = { commit: 'new', generated_at: 'today', manifestDigest: 'inputs' };
    const run = { commit: 'new', previewFlags: ['a', 'b', 'c'], flags: { a: entry } };
    const index = { ...run, flags: { a: entry, b: { ...entry, commit: 'old' } } };
    expect(coverage(index, run, 'new')).toEqual({ missing: ['c'], mismatched: [] });
    expect(coverage({ ...index, flags: { a: index.flags.b } }, run, 'new').mismatched).toEqual(['a']);
    expect(() => coverage(index, run, 'old')).toThrow('revision');
});

test('an empty manual run cannot advance the index, while a fully retired registry may publish', () => {
    const run = { commit: 'new', previewFlags: [], flags: {} };
    expect(() => coverage(run, run, 'new', true)).toThrow('No preview flags selected');
    expect(coverage(run, run, 'new')).toEqual({ missing: [], mismatched: [] });
});

test('a partial publish drops promoted flags and keeps unrelated preview revisions', () => {
    const prior = { commit: 'old', flags: { retained: { commit: 'old' }, promoted: { commit: 'old' } } };
    const run = { commit: 'new', previewFlags: ['retained', 'new'], flags: { new: { commit: 'new', manifestDigest: 'inputs' } } };
    const next = mergePreviewIndex(prior, run);
    expect(next.flags).toEqual({ retained: prior.flags.retained, ...run.flags });
    expect(coverage(next, run, 'new', true)).toEqual({ missing: [], mismatched: [] });
    expect(coverage({ ...next, flags: { ...next.flags, ...prior.flags } }, run, 'new', true).mismatched).toEqual(['promoted']);
});
