import { describe, expect, test, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { CACHE_KEY_PARAMS, keyedRequest } from '../src/utils/cacheKey';
import { VIEW_PARAMS } from '../src/utils/preview';

// The Workers cache keys on path + query, so an unread parameter (#480: the stat card's `v` day bucket) was a
// miss and a render per value. worker.ts keys every page request on keyedRequest's URL.
const keyed = (u: string, init?: RequestInit) => keyedRequest(new Request(`https://gameonpaper.com${u}`, init)).url.replace('https://gameonpaper.com', '');

describe('keyedRequest', () => {
    test("drops the stat card's day bucket and any other unread parameter", () => {
        expect(keyed('/nba/players/1628983/card.png?season=2026&v=2026-11-19')).toBe('/nba/players/1628983/card.png?season=2026');
        expect(keyed('/year/2025/team/61?x=1&utm_source=x&fbclid=abc')).toBe('/year/2025/team/61?x=1');
        expect(keyed('/game/401856682?cachebust=123')).toBe('/game/401856682');
    });
    test('browser column choices share the same leaderboard HTML', () => {
        const board = '/leaders/teams?season=2025&sort=play_stuffed_off_rush';
        for (const columns of ['', 'conference.first.last']) {
            expect(keyed(board + '&hide=' + columns)).toBe(keyed(board));
        }
    });
    test('keeps every read parameter, in name order, repeated values in their order', () => {
        expect(keyed('/nba/team/2?season=2026&s=9&p=3&p=1&side=defense')).toBe('/nba/team/2?p=3&p=1&s=9&season=2026&side=defense');
        expect(keyed('/game/matchup?homeTeamId=59&awaySeason=2026')).toBe('/game/matchup?awaySeason=2026&homeTeamId=59');
        const admin = { headers: { cookie: 'theme=dark; gop_admin=v2.abc.def' } };
        expect(keyed('/game/401856682?flags=bball-poe:on&view=public&source=shield&preview_key=k&admin_view=live', admin))
            .toBe('/game/401856682?admin_view=live&flags=bball-poe%3Aon&preview_key=k&source=shield&view=public');
    });
    test('owner preview selectors never fragment public responses', () => {
        expect(keyed('/game/401856682?frame=foo&surface=preview&addon=dossier')).toBe('/game/401856682');
        const path = '/admin/access?frame=foo&surface=preview&addon=dossier';
        expect(keyed(path)).toBe(path);
    });
    test('keys a request without the admin cookie without the admin-only overrides, which only an admin render reads', () => {
        expect(keyed('/game/401856682?flags=bball-poe:on&view=public&source=shield&preview_key=k&admin_view=live')).toBe('/game/401856682?preview_key=k&view=public');
        expect(keyed('/nba/standings?view=seeds&admin_view=preview', { headers: { cookie: 'gop_admin=' } })).toBe('/nba/standings?view=seeds');
        expect(keyed('/mbb/bracketology?admin_view=preview&view=standings', { headers: { cookie: 'gop_preview=1' } })).toBe('/mbb/bracketology?view=standings');
    });
    test("leaves Astro's endpoints, /admin, /pro and non-GET requests as sent", () => {
        for (const u of ['/_server-islands/X?e=1&p=2&z=3', '/admin/api/purge-game?ids=1&z=1', '/pro/portal?metric=rapm&z=1', '/preview/pro/portal?pos=QB&metric=rapm',
            '/plus/fourth-downs?call=go&verdict=disagree&z=1', '/preview/plus/fourth-downs?zone=rz'])
            expect(keyed(u)).toBe(u);
        expect(keyed('/api/search?z=1', { method: 'POST', body: 'x' })).toBe('/api/search?z=1');
        expect(keyed('/nba')).toBe('/nba');
    });
    test('keeps the headers (cookies carry the admin session and preview flags)', () => {
        const r = keyedRequest(new Request('https://gameonpaper.com/nba?z=1', { headers: { cookie: 'gop_admin=1' } }));
        expect(r.headers.get('cookie')).toBe('gop_admin=1');
    });
});

// The guard on the list: every parameter name a page reads must be kept, or that page would render its default
// for every value. Scans src/ for literal searchParams reads and the *_PARAM constants; /admin and /pro are not
// keyed (above), so their reads are skipped.
describe('CACHE_KEY_PARAMS covers every parameter src/ reads', () => {
    const src = new URL('../src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : /\.(ts|astro|svelte)$/.test(f) && files.push(p); });
    walk(src);
    // /plus is unkeyed (UNKEYED) and never cached like /pro; utils/fourthDownHistory.ts is read only by /plus/fourth-downs
    // and utils/proMbb.ts and utils/proMbbBuilder.ts only by /pro/mbb, routes/basketball/staffWorkspace.ts only by the /pro staff pages,
    // utils/proPortalMatch.ts only by /pro/portal/match, features/playFinder only by /pro/plays
    // /account and /billing are unkeyed too (per subscriber, never cached)
    const scanned = files.filter((f) => !/\/pages\/(admin|pro|plus|account|billing)\/|\/pages\/account\.astro$|\/utils\/(fourthDownHistory|proMbb|proMbbBuilder|proPortalMatch)\.ts$|\/routes\/basketball\/staffWorkspace\.ts$|\/features\/playFinder\//.test(f.replaceAll('\\', '/')));
    const names = new Map<string, string>();
    const read = /\b(?:searchParams|sp|q|query|params)\.(?:get|has|getAll)\(\s*['"]([\w-]+)['"]/g;
    // Cache identity depends on the value even when only its defining module reads it.
    const constant = /\bconst\s+\w+_PARAM\s*=\s*['"]([\w-]+)['"]/g;
    // routes/basketball/scoreboard.ts reads through a `param(k)` wrapper
    const wrapped = /\bparam\(\s*['"]([\w-]+)['"]/g;
    for (const f of scanned) {
        const text = readFileSync(f, 'utf8');
        // client-side reads (window.location) see the browser's URL, not the keyed one, and are skipped
        for (const re of [read, constant, wrapped]) for (const m of text.matchAll(re)) names.set(m[1], f.slice(src.length));
    }
    for (const f of ['basketball/shotFilters.ts', 'nba/shotViews.ts']) for (const m of readFileSync(join(src, f), 'utf8').matchAll(/'(shot_\w+)'/g)) names.set(m[1], f);

    test('the scan finds the reads it is meant to (a broken regex would pass vacuously)', () => {
        for (const n of ['season', 'awaySeason', 'shot_zone', 'shot_opp', 'shift_on', 'view', 'order', 'preview_key', 'flags', 'conference', 'impact', 'date']) expect(names.has(n), n).toBe(true);
    });
    test('every scanned name is kept', () => {
        // the preview switcher's two are read, and kept, on the never-cached /preview surface only (test/viewAs.test.ts)
        const missing = [...names].filter(([n]) => !CACHE_KEY_PARAMS.has(n) && !VIEW_PARAMS.has(n)).map(([n, f]) => `${n} (${f})`);
        expect(missing).toEqual([]);
    });
});

describe('worker.ts', () => {
    test('the default entrypoint hands the keyed request to the cached Site entrypoint', async () => {
        vi.resetModules();
        vi.doMock('@astrojs/cloudflare/handler', () => ({ handle: vi.fn() }));
        const { default: worker } = await import('../src/worker');
        const fetch = vi.fn(async (r: Request) => new Response(r.url));
        const res = await worker.fetch!(new Request('https://gameonpaper.com/nba/team/2/card.png?season=2026&v=2026-11-19') as any, {} as Env, { exports: { Site: { fetch } } } as any);
        expect(await res.text()).toBe('https://gameonpaper.com/nba/team/2/card.png?season=2026');
    });
    // ACC-2026-0147: a signed-in admin got the cached public copy of /nfl/year/2026/type/3/week/4 (CF-Cache-Status: HIT
    // with the gop_admin cookie), so the Feedback button, rendered only for an authed request, never showed
    test('a page request with the admin cookie renders uncached; /admin, other methods and no cookie go to Site', async () => {
        vi.resetModules();
        const handle = vi.fn(async () => new Response('rendered'));
        vi.doMock('@astrojs/cloudflare/handler', () => ({ handle }));
        const { default: worker } = await import('../src/worker');
        const fetch = vi.fn(async () => new Response('site'));
        const ctx = { exports: { Site: { fetch } } } as any;
        const go = async (path: string, init?: RequestInit) =>
            (await worker.fetch!(new Request(`https://gameonpaper.com${path}`, init) as any, {} as Env, ctx)).text();
        const admin = { headers: { cookie: 'theme=dark; gop_admin=v2.abc.def' } };
        expect(await go('/nfl/year/2026/type/3/week/4', admin)).toBe('rendered');
        expect(await go('/year/2025/type/3/week/1?utm_source=bsky&flags=nfl', { ...admin, method: 'HEAD' })).toBe('rendered');
        expect(handle).toHaveBeenCalledTimes(2);
        // keyed like the public request: the unread utm_source dropped, the admin's ?flags= kept
        expect((handle.mock.calls[1] as any)[0].url).toBe('https://gameonpaper.com/year/2025/type/3/week/1?flags=nfl');
        // the purge endpoints must run in Site (a purge reaches only its caller's entrypoint)
        expect(await go('/admin/api/purge-game?tags=week-complete', admin)).toBe('site');
        expect(await go('/preview/admin', admin)).toBe('site');
        expect(await go('/nfl/year/2026/type/3/week/4', { ...admin, method: 'POST' })).toBe('site');
        expect(await go('/nfl/year/2026/type/3/week/4')).toBe('site');
        expect(await go('/nfl/year/2026/type/3/week/4', { headers: { cookie: 'gop_admin=' } })).toBe('site');
        expect(await go('/nfl/year/2026/type/3/week/4', { headers: { cookie: 'not_gop_admin=1' } })).toBe('site');
        expect(handle).toHaveBeenCalledTimes(2);
    });
    test('wrangler.jsonc caches Site and not the default entrypoint', () => {
        const cfg = readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8');
        expect(cfg).toMatch(/"default":\s*\{\s*"type":\s*"worker",\s*"cache":\s*\{\s*"enabled":\s*false\s*\}/);
        expect(cfg).toMatch(/"Site":\s*\{\s*"type":\s*"worker",\s*"cache":\s*\{\s*"enabled":\s*true\s*\}/);
    });
});
