import { describe, expect, it } from 'vitest';
import { failedAnswer, leaked, linkSamples, opened, soldColumns, soldData, soldEarly, unvisited, visits, withSwitches } from '../scripts/lib/visitor-check.mjs';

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

    it("skips Plus's own views and looks for the free part while Plus is not on sale", () => {
        const manifest = { 'bball-draft-board': { routes: ['/mbb/draft?view=board', '/mbb/draft?view=seasons&season=2025'] }, 'bball-impact': { routes: ['/p'], selector: '#impact-rapm' } };
        const flags = Object.keys(manifest);
        expect([...visits(manifest, flags, [], false)]).toEqual([['/mbb/draft?view=board', [{ flag: 'bball-draft-board', selector: '[data-flag="bball-draft-board"]' }]], ['/p', [{ flag: 'bball-impact', selector: '#impact-table #impact-bpm td:not(:empty)' }]]]);
        expect(visits(manifest, flags).size).toBe(3);
    });

    it("finds Plus's numbers in a page's data, and not a key without one", () => {
        const states = { 'gop-plus': 'preview' };
        expect(soldData('/nba', 'props="{&quot;war&quot;:[0,3.2],&quot;rapm&quot;:[0,null]}" {"poe": -1.4, "bpm": 2}', states)).toEqual(['war', 'poe']);
        expect(soldData('/mbb/pros', '{"war":3.2}', states)).toEqual([]);
        expect(soldData('/nba', '{"war":3.2}', { 'gop-plus': 'on' })).toEqual([]);
    });

    it("counts every failed answer but the browser reports' own limit", () => {
        expect(failedAnswer(429, '/api/client-log')).toBe(false);
        expect([[500, '/api/client-log'], [429, '/api/nba/live'], [404, '/nba'], [200, '/nba']].map(([s, p]) => failedAnswer(s as number, p as string))).toEqual([true, true, true, false]);
    });

    it('names a section still in preview and words about Plus before it is on sale', () => {
        expect(leaked(['a', 'b', 'b', 'not-a-flag'], { a: 'on', b: 'preview' })).toEqual(['b']);
        expect(soldEarly('Impact (Plus) with GoP Plus and GoP Plus', { 'gop-plus': 'preview' })).toEqual(['(Plus)', 'GoP Plus']);
        expect(soldEarly('with GoP Plus', { 'gop-plus': 'on' })).toEqual([]);
        expect(soldEarly('Plus/minus: +7', { 'gop-plus': 'preview' })).toEqual([]);
    });

    it('names a Plus section that is on but not on sale, and Plus columns outside the pages built on them', () => {
        const states = { 'bball-war': 'on', 'bball-impact': 'on', 'gop-plus': 'preview' };
        const plus = ['bball-war', 'bball-impact'];
        expect(leaked(['bball-war', 'bball-impact'], states, plus)).toEqual(['bball-war']);
        expect(leaked(['bball-war'], { ...states, 'gop-plus': 'on' }, plus)).toEqual([]);
        expect(soldColumns('/nba', ['Player', ' WAR ▼', 'PTS'], states)).toEqual(['WAR']);
        expect(soldColumns('/nba/players/1?season=2026', ['POE', 'EPV+', 'BPM'], states)).toEqual(['POE', 'EPV+']);
        for (const r of ['/mbb/pros?school=96', '/nba/players/stretches', '/nba/methods', '/glossary']) expect(soldColumns(r, ['WAR'], states), r).toEqual([]);
        expect(soldColumns('/nba', ['WAR'], { ...states, 'gop-plus': 'on' })).toEqual([]);
    });

    it('names an opened flag it has no page for', () => {
        expect(unvisited({ a: { routes: ['/x'] }, b: { routes: [] } }, ['a', 'b', 'c'])).toEqual(['b', 'c']);
    });

    it('visits the pages a switch runs on, and still names a switch nobody gave a page', () => {
        const manifest = withSwitches({ a: { routes: ['/x'] } });
        const flags = ['a', 'queue-repacks', 'queue-webhooks'];
        expect([...visits(manifest, flags)]).toEqual([['/x', [{ flag: 'a', selector: '[data-flag="a"]' }]], ['/game/401856682', []], ['/nfl/game/401873094', []]]);
        expect(unvisited(manifest, flags)).toEqual(['queue-webhooks']);
        expect(withSwitches({ 'queue-repacks': { routes: ['/own'] } })['queue-repacks'].routes).toEqual(['/own']);
    });

    it('follows one link of each shape and leaves other sites alone', () => {
        expect(linkSamples(['/nba/players/1?season=2026', '/nba/players/2?season=2025', '/nba/players/2', '/nba/teams?view=grid', '/nba/teams?view=table', 'https://example.com/a', '#top']))
            .toEqual(['/nba/players/1?season=2026', '/nba/players/2', '/nba/teams?view=grid', '/nba/teams?view=table', '/']);
    });
});
