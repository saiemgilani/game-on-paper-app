import { describe, expect, test } from 'vitest';
// @ts-ignore -- plain .mjs helper shared with scripts/smoke-check.mjs
import { checkRoute, ESPN_RETRY_PAUSE_MS, espnDown, gradeResponse, smokeSummary, SMOKE_MAX_MS, SMOKE_ROUTES } from '../scripts/lib/smoke-checks.mjs';
import { gameTitle, playerTitle } from '../src/utils/seo';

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
        // a page cached before its title changed still carries the old one, and only that one string is let through
        const renamed = { path: '/team/333', expect: 'Alabama Football', was: 'Alabama | EPA per play' };
        expect(gradeResponse(renamed, ok)).toBeNull();
        expect(gradeResponse(renamed, { ...ok, body: '<title>Not Found</title>' })).toBe('the page lacks "Alabama Football"');
        // a page rendered now must carry the new one: only a copy the edge held is excused
        expect(gradeResponse(renamed, { ...ok, headers: { 'cf-cache-status': 'HIT' } })).toBeNull();
        expect(gradeResponse(renamed, { ...ok, headers: { 'cf-cache-status': 'MISS' } })).toBe('the page lacks "Alabama Football"');
        // a route's own limit replaces the default
        expect(gradeResponse({ ...route, maxMs: 60_000 }, { ...ok, ms: SMOKE_MAX_MS + 1 })).toBeNull();
    });

    test('a cached copy with its old title passes and says so', async () => {
        const deps = { site: async () => ({ ...ok, headers: { 'cf-cache-status': 'HIT' } }), espnDown: async () => null, wait: async () => {} };
        const old = await checkRoute({ path: '/team/333', expect: 'Alabama Football', was: 'Alabama | EPA per play' }, deps);
        expect(old).toMatchObject({ problem: null, oldTitle: true });
        expect(smokeSummary('https://x', [old])).toContain('cached copy with its old title');
        expect(await checkRoute(route, deps)).toMatchObject({ problem: null, oldTitle: false });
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
        expect(smokeSummary('x', [{ path: '/', status: 200, ms: 1, attempts: 1, problem: null }])).toContain('all 1 routes checked ok');
        const skip = smokeSummary('x', [
            { path: '/', status: 200, ms: 1, attempts: 1, problem: null },
            { path: '/game/1', status: 503, ms: 1, attempts: 3, problem: null, skipped: 'ESPN is unavailable (HTTP 502), so the page could not be checked: HTTP 503, expected 200' },
        ]);
        expect(skip).toContain('all 1 routes checked ok, 1 skipped (ESPN unavailable)');
        expect(skip).toContain('| `/game/1` | 503 | 1 | 3 | SKIP: ESPN is unavailable (HTTP 502)');
    });
});

describe('a game page when ESPN is down (checkRoute)', () => {
    const game = SMOKE_ROUTES.find((r: { path: string }) => r.path === '/game/401856682');
    if (!game) throw new Error('Missing smoke game');
    const page = { status: 200, ms: 900, body: `<html><head>${game.expect}</head></html>`, headers: {} };
    // GameRoute.astro's error pages: no ESPN page at all, and a processed payload that does not render
    const errorPage = { status: 200, ms: 300, body: '<title>Game Not Found</title>', headers: {} };
    const unprocessable = { status: 200, ms: 300, body: '<title>Game Unprocessable</title>', headers: {} };
    const unavailable = { status: 503, ms: 300, body: '<title>Not Found</title>', headers: {} };
    const crashed = { status: 500, ms: 300, body: 'Internal Server Error', headers: {} };

    /** `answers`: the site's answer per try (the last repeats); `espn`: what espnDown says. Counts every call. */
    function run(answers: any[], espn: string | null, route: any = game) {
        const calls = { site: 0, espn: 0, waits: [] as number[] };
        const deps = {
            site: async () => answers[Math.min(calls.site++, answers.length - 1)],
            espnDown: async () => { calls.espn++; return espn; },
            wait: async (ms: number) => { calls.waits.push(ms); },
        };
        return checkRoute(route, deps).then((r: any) => ({ r, calls }));
    }

    test('the game routes are settled finals per football league, each with the ESPN read and its scored title', () => {
        const games = SMOKE_ROUTES.filter((r: any) => /\/game\/\d+$/.test(r.path));
        expect(games.map((r: any) => r.path)).toEqual(['/game/401856682', '/nfl/game/401772944']);
        for (const r of games) {
            expect(r.espn).toBe(`https://cdn.espn.com/core/${r.path.startsWith('/nfl') ? 'nfl' : 'college-football'}/playbyplay?gameId=${r.path.split('/').pop()}&xhr=1&render=false&userab=18`);
        }
        // GamePage's title for a processed final, built by seo.ts gameTitle (HTML-escaped as Astro renders it), so a
        // change to the title fails here and not in the next deploy's smoke
        const html = (s: string) => `<title>${s.replace(/&/g, '&amp;')}</title>`;
        expect(games[0].expect).toBe(html(gameTitle({ hasScore: true, away: 'Ohio State', awayScore: 23, home: 'Texas', homeScore: 24, season: 2026, week: 2 } as any)));
        expect(games[1].expect).toBe(html(gameTitle({ hasScore: true, away: 'Las Vegas', awayScore: 7, home: 'Denver', homeScore: 10, season: 2025, week: 10 } as any)));
        const player = SMOKE_ROUTES.find((r: any) => r.path.startsWith('/players/'));
        // the whole title up to its colon: the player, the season and the page kind, never a generic prefix
        if (!player) throw new Error('Missing smoke player');
        expect(player.expect).toBe(`<title>${playerTitle({ position: 'Quarterback', name: 'Fernando Mendoza', season: 2025 } as any).split(':')[0]}`);
    });

    test('a working page passes on its first try and never asks ESPN', async () => {
        const { r, calls } = await run([page], 'HTTP 502');
        expect(r).toMatchObject({ problem: null, attempts: 1 });
        expect('skipped' in r ? r.skipped : undefined).toBeUndefined();
        expect(calls.espn).toBe(0);
    });

    test('ESPN down: the 503 it causes is skipped, named, not failed', async () => {
        const { r, calls } = await run([unavailable], 'HTTP 502');
        expect(r.problem).toBeNull();
        expect(r.skipped).toBe('ESPN is unavailable (HTTP 502), so the page could not be checked: HTTP 503, expected 200');
        expect(r.attempts).toBe(3);
        expect(calls.espn).toBe(1);
    });

    test('ESPN down: the error page in place of the game is skipped too', async () => {
        const { r } = await run([errorPage], 'TimeoutError');
        expect(r.problem).toBeNull();
        expect(r.skipped).toMatch(/^ESPN is unavailable \(TimeoutError\).*the page lacks/);
    });

    test('ESPN down never excuses a 500, an unprocessable page, a slow page or no answer', async () => {
        const challenge503 = { status: 503, ms: 100, body: '<title>Just a moment...</title>', headers: { 'cf-mitigated': 'challenge' } };
        for (const answer of [crashed, unprocessable, challenge503, { ...page, ms: 61_000 }]) {
            const { r } = await run([answer], 'HTTP 502');
            expect(r.problem).toBeTruthy();
            expect('skipped' in r ? r.skipped : undefined).toBeUndefined();
        }
        const calls = { n: 0 };
        const r = await checkRoute(game, { site: async () => { calls.n++; throw new Error('socket hang up'); }, espnDown: async () => 'HTTP 502', wait: async () => {} });
        if (!('problem' in r)) throw new Error('Expected a failed smoke check');
        expect(r.problem).toMatch(/^no answer/);
        expect('skipped' in r ? r.skipped : undefined).toBeUndefined();
    });

    test('ESPN answering: a broken final page gets one more try after a short pause, then fails', async () => {
        const { r, calls } = await run([unavailable], null);
        expect(r.problem).toBe('HTTP 503, expected 200');
        expect('skipped' in r ? r.skipped : undefined).toBeUndefined();
        expect(r.attempts).toBe(4);
        expect(calls.waits).toEqual([10_000, 10_000, ESPN_RETRY_PAUSE_MS]);
        const missing = await run([errorPage], null);
        expect(missing.r.problem).toBe(`the page lacks ${JSON.stringify(game.expect)}`);
    });

    test('ESPN answering again: the one more try passes a page ESPN had held up', async () => {
        const { r } = await run([unavailable, unavailable, unavailable, page], null);
        expect(r).toMatchObject({ problem: null, attempts: 4, status: 200 });
    });

    test('a route without an ESPN read never asks ESPN, and its failure stands', async () => {
        const { r, calls } = await run([crashed], 'HTTP 502', { path: '/team/333', expect: 'Alabama | EPA per play' });
        expect(r.problem).toBe('HTTP 500, expected 200');
        expect(calls.espn).toBe(0);
        expect(r.attempts).toBe(3);
    });

    test('espnDown: the game is up; no game, a non-2xx, HTML in its place or a thrown fetch is down, named', async () => {
        const answer = (status: number, text: string) => async () => new Response(text, { status });
        expect(await espnDown('u', answer(200, '{"gamepackageJSON":{"header":{"competitions":[{"id":"1"}]}}}'))).toBeNull();
        expect(await espnDown('u', answer(200, '{}'))).toBe('no game in the answer');
        // the URL's game, not another one
        const game5 = 'https://cdn.espn.com/core/nfl/playbyplay?gameId=5&xhr=1';
        expect(await espnDown(game5, answer(200, '{"gamepackageJSON":{"header":{"id":"5","competitions":[{"id":"5"}]}}}'))).toBeNull();
        expect(await espnDown(game5, answer(200, '{"gamepackageJSON":{"header":{"id":"6","competitions":[{"id":"6"}]}}}'))).toBe('no game in the answer');
        expect(await espnDown('u', answer(200, '{"gamepackageJSON":{}}'))).toBe('no game in the answer');
        expect(await espnDown('u', answer(503, ''))).toBe('HTTP 503');
        // a refusal of the asker is not an outage: the page's failure stands
        expect(await espnDown('u', answer(403, 'Access Denied'))).toBeNull();
        expect(await espnDown('u', answer(429, ''))).toBeNull();
        expect(await espnDown('u', answer(200, '<html>scoreboard</html>'))).toMatch(/^SyntaxError/);
        expect(await espnDown('u', async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); })).toBe('TimeoutError timed out');
    });
});
