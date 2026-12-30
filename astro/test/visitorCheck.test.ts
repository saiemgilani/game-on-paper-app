import { describe, expect, it } from 'vitest';
import { leaked, linkSamples, opened, soldEarly, visits } from '../scripts/lib/visitor-check.mjs';

describe('the visitor check of a promotion', () => {
    it('takes the flags the pull request turns on, not ones already on, turned off or new in preview', () => {
        expect(opened({ a: 'preview', b: 'on', c: 'on', d: 'off' }, { a: 'on', b: 'on', c: 'preview', d: 'on', e: 'on', f: 'preview' })).toEqual(['a', 'd', 'e']);
    });

    it('visits every route once with each root it must show', () => {
        const manifest = { a: { routes: ['/x', '/y'] }, b: { routes: ['/x'], selector: '#b' }, c: { routes: ['/z'], selector: null }, d: { routes: ['/y'], selectors: { '/y': '.d' } }, e: { routes: ['/closed'] } };
        expect([...visits(manifest, ['a', 'b', 'c', 'd'], ['/home'])]).toEqual([
            ['/home', []],
            ['/x', [{ flag: 'a', selector: '[data-flag="a"]' }, { flag: 'b', selector: '#b' }]],
            ['/y', [{ flag: 'a', selector: '[data-flag="a"]' }, { flag: 'd', selector: '.d' }]],
            ['/z', []],
        ]);
    });

    it('names a section still in preview and words about Plus before it is on sale', () => {
        expect(leaked(['a', 'b', 'b', 'not-a-flag'], { a: 'on', b: 'preview' })).toEqual(['b']);
        expect(soldEarly('Impact (Plus) with GoP Plus and GoP Plus', { 'gop-plus': 'preview' })).toEqual(['(Plus)', 'GoP Plus']);
        expect(soldEarly('with GoP Plus', { 'gop-plus': 'on' })).toEqual([]);
        expect(soldEarly('Plus/minus: +7', { 'gop-plus': 'preview' })).toEqual([]);
    });

    it('follows one link of each shape and leaves other sites alone', () => {
        expect(linkSamples(['/nba/players/1?season=2026', '/nba/players/2?season=2025', '/nba/players/2', '/nba/teams?view=grid', '/nba/teams?view=table', 'https://example.com/a', '#top']))
            .toEqual(['/nba/players/1?season=2026', '/nba/players/2', '/nba/teams?view=grid', '/nba/teams?view=table', '/']);
    });
});
