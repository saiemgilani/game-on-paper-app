import { describe, expect, test } from 'vitest';
// @ts-ignore -- plain .mjs helper shared with scripts/smoke-check.mjs
import { gradeResponse, smokeSummary, SMOKE_MAX_MS, SMOKE_ROUTES } from '../scripts/lib/smoke-checks.mjs';

const route = { path: '/team/333', expect: 'Alabama | EPA per play' };
const ok = { status: 200, ms: 400, body: '<title>Alabama | EPA per play &amp; advanced stats</title>', headers: {} };

describe('the post-deploy smoke check', () => {
    test('a page with its status, its known string and a fast answer passes', () => {
        expect(gradeResponse(route, ok)).toBeNull();
    });

    test('a wrong status, a missing string and a slow answer each fail, named', () => {
        expect(gradeResponse(route, { ...ok, status: 500 })).toBe('HTTP 500, expected 200');
        // the 404 and error pages answer with the title "Not Found": a 200 without the string is not the page
        expect(gradeResponse(route, { ...ok, body: '<title>Not Found</title>' })).toBe('the page lacks "Alabama | EPA per play"');
        expect(gradeResponse(route, { ...ok, ms: SMOKE_MAX_MS + 1 })).toBe(`slow: ${SMOKE_MAX_MS + 1} ms, over the ${SMOKE_MAX_MS} ms limit`);
        // a route's own limit replaces the default
        expect(gradeResponse({ ...route, maxMs: 60_000 }, { ...ok, ms: SMOKE_MAX_MS + 1 })).toBeNull();
    });

    test('a Cloudflare challenge is named as one, whatever else the answer holds', () => {
        const challenged = { status: 403, ms: 100, body: '<title>Just a moment...</title>', headers: { 'cf-mitigated': 'challenge' } };
        expect(gradeResponse(route, challenged)).toMatch(/^Cloudflare challenged it \(HTTP 403\).*CF_EVIDENCE_BYPASS/);
    });

    test('the routes cover the kinds of page the deploy serves, each with a string to find', () => {
        const paths = SMOKE_ROUTES.map((r: { path: string }) => r.path);
        expect(paths).toContain('/health');
        expect(paths).toContain('/');
        expect(paths.some((p: string) => p.startsWith('/game/'))).toBe(true);
        expect(paths.some((p: string) => p.startsWith('/team/'))).toBe(true);
        expect(paths.some((p: string) => p.startsWith('/players/'))).toBe(true);
        expect(new Set(paths).size).toBe(paths.length);
        for (const r of SMOKE_ROUTES) expect(r.expect.length, r.path).toBeGreaterThan(8);
    });

    test('the job summary counts failures and escapes a pipe in a problem', () => {
        const md = smokeSummary('https://gameonpaper.com', [
            { path: '/', status: 200, ms: 120, attempts: 1, problem: null },
            { path: '/nfl', status: 200, ms: 90, attempts: 3, problem: 'the page lacks "<title>NFL | Game on Paper</title>"' },
        ]);
        expect(md).toContain('1 of 2 routes failed');
        expect(md).toContain('| `/` | 200 | 120 | 1 | ok |');
        expect(md).toContain('FAIL: the page lacks "<title>NFL \\| Game on Paper</title>"');
        expect(smokeSummary('x', [{ path: '/', status: 200, ms: 1, attempts: 1, problem: null }])).toContain('all 1 routes ok');
    });
});
