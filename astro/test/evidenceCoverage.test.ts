import { expect, test } from 'vitest';
import { coverage, matchesDetails } from '../scripts/lib/staged-coverage.mjs';
import { mergePreviewIndex } from '../scripts/lib/evidence-coverage.mjs';

test('a partial publish verifies new revisions and reports missing registry keys separately', () => {
    const entry = { commit: 'new', generated_at: 'today', manifestDigest: 'inputs' };
    const run = { commit: 'new', previewFlags: ['a', 'b', 'c'], flags: { a: entry } };
    const index = { ...run, flags: { a: entry, b: { ...entry, commit: 'old' } } };
    expect(coverage(index, run, 'new', true)).toEqual({ missing: ['c'], mismatched: [] });
    expect(coverage({ ...index, flags: { a: index.flags.b } }, run, 'new', true).mismatched).toEqual(['a']);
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

test('binds the selected cards to the staged registry, timing and observations', () => {
    const entry = { commit: 'new', manifestDigest: 'inputs', routes: ['/about'] };
    const run = { commit: 'new', previewFlags: ['a', 'b'], flags: { a: entry } };
    const index = { ...run, flags: { a: entry, b: entry } };
    expect(coverage(index, run, 'new').mismatched).toEqual(['b']);
    expect(coverage(index, run, 'new', true).mismatched).toEqual([]);
    for (const previewFlags of [['a'], ['a', 'a'], ['../b']]) {
        expect(() => coverage({ ...index, previewFlags }, run, 'new', true)).toThrow('registry');
    }
    expect(() => coverage({ ...index, method: 'local-build' }, run, 'new', true)).toThrow('metadata');
    expect(coverage({ ...index, flags: { a: { ...entry, routes: [] } } }, run, 'new', true).mismatched).toEqual(['a']);
});

test('a matching digest alone cannot hide an altered detail card', () => {
    const routes = ['/about'];
    const entry = { commit: 'new', routes, statuses: { E2: 'fail' }, servedVersions: { '/about': ['build'] } };
    const card = { ...entry, flag: 'about-page', manifest: { routes }, checks: { E2: { status: 'fail' } } };
    expect(matchesDetails('about-page', entry, card, structuredClone(card))).toBe(true);
    const edited = { ...card, checks: { ...card.checks, E6: { prs: [1, 2] } } };
    expect(matchesDetails('about-page', entry, edited, card)).toBe(false);
    for (const change of [{ servedVersions: {} }, { manifest: {} }, { checks: { E2: { status: 'pass' } } }]) {
        expect(matchesDetails('about-page', entry, { ...card, ...change }, { ...card, ...change })).toBe(false);
    }
});
