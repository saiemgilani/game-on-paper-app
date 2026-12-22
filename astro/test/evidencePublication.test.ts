import { describe, expect, test, vi } from 'vitest';
import { deploymentTracker, publicationProblems } from '../scripts/lib/evidence-deployment.mjs';
import { manifestDigest } from '../scripts/lib/evidence-registry.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

const commit = '19e8bb7b74c069e338c79eb089d0155fd5886d12';
const build = commit + '-51064130640';
const base = 'https://gameonpaper.com';
const name = 'team-epa-timeline';
const manifest = FLAG_EVIDENCE[name];
const routes = manifest.routes;
const expected = { [name]: { manifestDigest: manifestDigest(manifest), routes } };
const method = 'production-preview';
const servedVersions = Object.fromEntries(routes.map(route => [route, [build]]));
const card = { ...expected[name], commit, method, servedVersions };
const index = { commit, method, flags: { [name]: card } };

describe('published production evidence', () => {
    test('matches every route, including an extra live route when verified', () => {
        expect(publicationProblems(index, build, expected)).toEqual([]);
        const live = '/nba/game/401910160';
        const extra = { ...card, routes: [...routes, live], servedVersions: { ...servedVersions, [live]: [build] } };
        expect(publicationProblems({ ...index, flags: { [name]: extra } }, build, expected)).toEqual([]);
    });
    test('rejects stale, partial, mixed and local measurements even on the same revision', () => {
        for (const flags of [
            {}, { ...index.flags, retired: card }, { [name]: { ...card, routes: routes.slice(1) } },
            { [name]: { ...card, manifestDigest: 'old' } }, { [name]: { ...card, method: 'local-build' } },
            { [name]: { ...card, commit: 'other' } }, { [name]: { ...card, servedVersions: {} } },
            { [name]: { ...card, servedVersions: { ...servedVersions, [routes[0]]: [build, commit + '-1'] } } },
        ]) expect(publicationProblems({ ...index, flags }, build, expected).length).toBeGreaterThan(0);
        expect(publicationProblems(index, commit + '-1', expected)).toContain(name);
        expect(publicationProblems({ ...index, method: 'local-build' }, build, expected)).toContain('index');
    });
    test('Lighthouse reset between two preview requests is not a site navigation', () => {
        // Replay the first route in run 51065951961 with the Chrome navigation
        // sequence observed using Lighthouse 12 on a persistent profile.
        const route = '/nba/game/401909088';
        const conflict = vi.fn();
        const tracker = deploymentTracker(commit, base, conflict);
        const visit = (url: string) => tracker.observe(route, {
            status: () => 200, request: () => ({ isNavigationRequest: () => true }), url: () => url,
            headers: () => url === base + '/preview' + route ? { 'x-gop-preview-version': build } : {},
        }, 'lighthouse');
        visit(base + '/preview' + route);
        visit('chrome://terms/');
        visit(base + '/preview' + route);
        expect(tracker.forRoutes([route])).toEqual({ [route]: [build] });
        expect(tracker.conflicted).toBe(false);
        visit(base + route);
        expect(tracker.conflicted).toBe(true);
        expect(conflict).toHaveBeenCalledWith(expect.objectContaining({ phase: 'lighthouse', reason: 'left-preview' }));
        const empty = deploymentTracker(commit, base, vi.fn());
        empty.observe(route, { status: () => 200, request: () => ({ isNavigationRequest: () => true }),
            url: () => 'chrome://terms/' }, 'lighthouse');
        empty.forRoutes([route]);
        expect(empty.conflicted).toBe(true);
    });

    test('a same-SHA redeploy stops the browser phase at the first conflicting navigation', () => {
        const conflict = vi.fn();
        const tracker = deploymentTracker(commit, base, conflict, '51064130640');
        const response = (version: string) => ({
            status: () => 200, request: () => ({ isNavigationRequest: () => true }),
            url: () => base + '/preview' + routes[0], headers: () => ({ 'x-gop-preview-version': version }),
        });
        tracker.observe(routes[0], response(build));
        expect(tracker.conflicted).toBe(false);
        const stale = deploymentTracker(commit, base, conflict, '51064130640');
        stale.observe(routes[0], response(commit + '-1'));
        expect(stale.conflicted).toBe(true);
        expect(conflict).toHaveBeenCalledOnce();
    });
});
