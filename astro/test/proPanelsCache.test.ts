/**
 * The basketball market panels are Pro's (owner 2026-12-11 22:00 ET, "Move them to pro odds"; features.ts BBALL_PRO_FLAGS):
 * the entitlement is the odds board's (any Pro tier, never Plus alone), read only on a basketball game page with a panel
 * live; a Pro render is no-store and reads through the data copy; once a panel flag is 'on', worker.ts sends a Pro viewer's
 * game page past Workers Caching, and everyone else gets the shared copy, which the middleware rendered without Pro. So a
 * Pro render is never stored for a free viewer, and a Pro viewer is never handed the free copy as theirs. In-memory KV.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret', PYTHON_HTTP_TOKEN: 'test', SDV_AUTH_TOKEN: 'test' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ ...(await import('./stubs/cloudflare-workers')), env: (await import('./helpers/memKV')).memEnv, cache: {} }));
const captured = vi.hoisted(() => [] as unknown[]);
vi.mock('@sentry/cloudflare', async (orig) => ({ ...(await orig<typeof import('@sentry/cloudflare')>()), captureException: (e: unknown) => { captured.push(e); } }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => { throw new Error(`unexpected fetch in test: ${url}`); },
}));

import { SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { rendersForPro, skipsCache } from '../src/utils/cacheKey';
import { FLAGS, isFeatureEnabled } from '../src/utils/features';
import { isBasketballGamePath, mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { clearPlusViewerMemo, proOddsViewer } from '../src/resources/pro';
import { gopStorage } from '../src/utils/telemetry';

const DAY = 86_400_000;
const GAME = '/nba/game/401766458';
const row = (tier: string, days = 30) => JSON.stringify({ tier, expires: new Date(Date.now() + days * DAY).toISOString() });
const sessionGets: string[] = [];
const get = SESSION.get.bind(SESSION);
SESSION.get = (async (k: string, ...rest: any[]) => { sessionGets.push(k); return (get as any)(k, ...rest); }) as any;
const cookie = async (email: string) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`;
const saved = { 'bball-lines': FLAGS['bball-lines'], 'bball-props': FLAGS['bball-props'], nba: FLAGS['nba'], 'gop-plus': FLAGS['gop-plus'] };

beforeEach(async () => {
    SESSION.m.clear();
    clearPlusViewerMemo();
    sessionGets.length = 0;
    await SESSION.put('pro:ent:coach@example.edu', row('analyst')); // a Pro tier: opens /pro/odds
    await SESSION.put('pro:ent:scout@example.edu', row('pro')); // another, read first with KV down
    await SESSION.put('pro:ent:fan@example.com', row('plus')); // Plus alone
    await SESSION.put('pro:ent:lapsed@example.edu', row('pro', -1)); // a Pro tier past its date
});
afterEach(() => { for (const [k, v] of Object.entries(saved)) FLAGS[k] = v; });

async function run(path: string, email?: string) {
    const locals: Record<string, any> = {};
    let memo: boolean | undefined;
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: email ? { cookie: await cookie(email) } : {} }),
        locals,
        cache: { set: vi.fn() },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async () => { memo = gopStorage.getStore()?.payloadMemo; return new Response('ok'); });
    return { res, locals, memo, cacheSets: ctx.cache.set.mock.calls.map((c: any[]) => c[0]) };
}

describe('the entitlement the panels share with the odds board', () => {
    test('any live Pro tier; never Plus alone, a lapsed Pro tier, no row or a forged cookie', async () => {
        expect(await proOddsViewer(await cookie('coach@example.edu'), 'pro-secret')).toMatchObject({ tier: 'analyst', email: 'coach@example.edu' });
        for (const email of ['fan@example.com', 'lapsed@example.edu', 'nobody@example.com']) {
            expect(await proOddsViewer(await cookie(email), 'pro-secret'), email).toBeNull();
        }
        expect(await proOddsViewer(`${PRO_COOKIE}=forged`, 'pro-secret')).toBeNull();
        expect(await proOddsViewer(null, 'pro-secret')).toBeNull();
    });
    test('the game page path, every basketball league; not the card image, a team page or football', () => {
        for (const p of ['/nba/game/401766458', '/wnba/game/1/', '/mbb/game/401909524', '/wbb/game/401911739']) expect(isBasketballGamePath(p), p).toBe(true);
        for (const p of ['/nba/game/401766458/card.png', '/nba/team/2', '/game/401628374', '/nfl/game/401671789', '/nba/games/find']) expect(isBasketballGamePath(p), p).toBe(false);
    });
});

describe('the middleware renders the panels for Pro only, and never caches that render', () => {
    test('flag on: Pro gets locals.pro, a no-store render and the data copy; free, Plus and lapsed get the cacheable page without it', async () => {
        FLAGS['nba'] = 'on'; FLAGS['bball-lines'] = 'on';
        const pro = await run(GAME, 'coach@example.edu');
        expect(pro.locals.pro).toMatchObject({ email: 'coach@example.edu' });
        expect(isFeatureEnabled('bball-lines', pro.locals)).toBe(true);
        expect(pro.res.headers.get('Cache-Control')).toBe('no-store');
        expect(pro.cacheSets.at(-1), 'Workers Caching told not to store it').toBe(false);
        expect(pro.memo).toBe(true);
        for (const email of [undefined, 'fan@example.com', 'lapsed@example.edu', 'nobody@example.com']) {
            sessionGets.length = 0;
            const free = await run(GAME, email);
            // the entitlement was asked (null), not skipped; with no cookie, nothing reaches KV
            expect(free.locals.pro, String(email)).toBeNull();
            if (!email) expect(sessionGets, 'no cookie, no KV read').toEqual([]);
            expect(isFeatureEnabled('bball-lines', free.locals), String(email)).toBe(false);
            expect(free.res.headers.get('Cache-Control'), String(email)).toBeNull(); // the shared copy: rendered without Pro
            expect(free.cacheSets, String(email)).not.toContain(false);
            expect(free.memo ?? false, String(email)).toBe(false);
        }
    });
    test("Plus launched too: a Plus viewer gets Plus's sections, still not the market panels", async () => {
        FLAGS['nba'] = 'on'; FLAGS['bball-props'] = 'on'; FLAGS['gop-plus'] = 'on';
        const plus = await run(GAME, 'fan@example.com');
        expect(plus.locals.plus).toMatchObject({ email: 'fan@example.com' });
        expect(plus.locals.pro).toBeNull();
        expect(isFeatureEnabled('bball-props', plus.locals)).toBe(false);
    });
    test.each(['pro:ent:', 'pro:since:'])('a failed %s read: the page renders without the panels, cacheable, never a 500, and is reported', async (prefix) => {
        FLAGS['nba'] = 'on'; FLAGS['bball-lines'] = 'on';
        captured.length = 0;
        const kvGet = SESSION.get;
        SESSION.get = (async (k: string, ...rest: any[]) => { if (k.startsWith(prefix)) throw new Error('KV down'); return (kvGet as any)(k, ...rest); }) as any;
        try {
            const r = await run(GAME, 'scout@example.edu');
            expect(r.res.status).toBe(200);
            expect(r.locals.pro).toBeNull();
            expect(r.res.headers.get('Cache-Control')).toBeNull();
            expect(captured.map((e) => (e as Error).message)).toEqual(['KV down']);
        } finally { SESSION.get = kvGet; }
    });
    test("a league the viewer cannot open (the site's 404): no entitlement read", async () => {
        FLAGS['nba'] = 'preview'; FLAGS['bball-lines'] = 'on'; // no preview cookie: /nba/** is the 404
        const r = await run(GAME, 'coach@example.edu');
        expect(r.locals.pro).toBeUndefined();
        expect(sessionGets).toEqual([]);
    });
    test('flags off for the viewer, or another page: no entitlement read and no locals.pro', async () => {
        FLAGS['nba'] = 'on';
        FLAGS['bball-lines'] = 'preview'; FLAGS['bball-props'] = 'preview'; // no preview cookie: not live for this viewer
        const r = await run(GAME, 'coach@example.edu');
        expect(r.locals.pro).toBeUndefined();
        expect(r.res.headers.get('Cache-Control')).toBeNull();
        FLAGS['bball-lines'] = 'on';
        expect((await run('/nba/team/2', 'coach@example.edu')).locals.pro).toBeUndefined();
        expect(sessionGets).toEqual([]);
    });
});

describe('which game-page requests skip Workers Caching (worker.ts)', () => {
    const req = async (path: string, email?: string, method = 'GET') =>
        new Request(`https://gameonpaper.com${path}`, { method, headers: email ? { cookie: await cookie(email) } : {} });
    const asks: string[] = [];
    const isPro = async (h: string) => { asks.push(h); return !!(await proOddsViewer(h, 'pro-secret')); };

    test('both flags preview or off: no request skips, and nothing is asked', async () => {
        asks.length = 0;
        for (const state of ['preview', 'off'] as const) {
            FLAGS['bball-lines'] = state; FLAGS['bball-props'] = state;
            for (const email of [undefined, 'coach@example.edu', 'fan@example.com']) {
                const r = await req(GAME, email);
                expect(skipsCache(r)).toBe(false);
                expect(await rendersForPro(r, isPro)).toBe(false);
            }
        }
        expect(asks).toEqual([]);
    });
    test('a flag on: only a Pro viewer on a game page renders uncached; anyone else gets the shared copy', async () => {
        FLAGS['bball-props'] = 'on';
        expect(await rendersForPro(await req(GAME, 'coach@example.edu'), isPro)).toBe(true);
        expect(await rendersForPro(await req('/wbb/game/401911739', 'coach@example.edu'), isPro)).toBe(true);
        expect(await rendersForPro(await req(GAME, 'coach@example.edu', 'HEAD'), isPro), 'HEAD').toBe(true);
        asks.length = 0;
        expect(await rendersForPro(await req(GAME), isPro), 'anonymous').toBe(false);
        expect(await rendersForPro(await req('/nba/team/2', 'coach@example.edu'), isPro), 'not a game page').toBe(false);
        expect(await rendersForPro(await req(GAME, 'coach@example.edu', 'POST'), isPro)).toBe(false);
        expect(asks, 'no cookie, no game page, no GET: never asked').toEqual([]);
        expect(await rendersForPro(await req(GAME, 'fan@example.com'), isPro), 'Plus alone').toBe(false);
        expect(await rendersForPro(await req(GAME, 'lapsed@example.edu'), isPro), 'lapsed').toBe(false);
        expect(await rendersForPro(new Request(`https://gameonpaper.com${GAME}`, { headers: { cookie: `${PRO_COOKIE}=forged` } }), isPro)).toBe(false);
    });
    test('worker.ts: Pro rendered uncached; Plus, anonymous, flags preview and a failed read get the Site copy', async () => {
        vi.resetModules();
        const handle = vi.fn(async () => new Response('rendered'));
        vi.doMock('@astrojs/cloudflare/handler', () => ({ handle }));
        const { FLAGS: F } = await import('../src/utils/features');
        const { default: worker } = await import('../src/worker');
        const site = vi.fn(async () => new Response('site'));
        const go = async (email?: string) => (await worker.fetch!(
            new Request(`https://gameonpaper.com${GAME}`, { headers: email ? { cookie: await cookie(email) } : {} }) as any,
            { PRO_COOKIE_SECRET: 'pro-secret' } as any, { exports: { Site: { fetch: site } } } as any)).text();
        const was = F['bball-lines'];
        try {
            F['bball-lines'] = 'preview';
            expect(await go('coach@example.edu'), 'flag preview').toBe('site');
            F['bball-lines'] = 'on';
            expect(await go('coach@example.edu')).toBe('rendered');
            expect(await go('fan@example.com')).toBe('site');
            expect(await go()).toBe('site');
            const kvGet = SESSION.get;
            SESSION.get = (async (k: string) => { if (k.startsWith('pro:ent:')) throw new Error('KV down'); return (kvGet as any)(k); }) as any;
            try { expect(await go('scout@example.edu'), 'KV down: the free page').toBe('site'); } finally { SESSION.get = kvGet; }
            expect(handle).toHaveBeenCalledTimes(1);
        } finally { F['bball-lines'] = was; }
    });
});
