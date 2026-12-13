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
import { hasProPanels, isBasketballGamePath, isNflGamePath, mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { clearPlusViewerMemo, proOddsViewer } from '../src/resources/pro';
import { ADMIN_COOKIE, mintAdminCookie } from '../src/utils/adminSession';
import { PLUS_VIEWER, PRO_VIEWER } from './helpers/viewers';
import { gopStorage } from '../src/utils/telemetry';

const DAY = 86_400_000;
const GAME = '/nba/game/401766458';
const row = (tier: string, days = 30) => JSON.stringify({ tier, expires: new Date(Date.now() + days * DAY).toISOString() });
const sessionGets: string[] = [];
const get = SESSION.get.bind(SESSION);
SESSION.get = (async (k: string, ...rest: any[]) => { sessionGets.push(k); return (get as any)(k, ...rest); }) as any;
const cookie = async (email: string) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`;
const saved = { 'nfl-props': FLAGS['nfl-props'], 'bball-lines': FLAGS['bball-lines'], 'bball-props': FLAGS['bball-props'], nba: FLAGS['nba'], 'gop-plus': FLAGS['gop-plus'], pro: FLAGS['pro'], 'pro-odds': FLAGS['pro-odds'] };
const adminCookie = async () => `${ADMIN_COOKIE}=${await mintAdminCookie('test-secret')}`;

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

async function run(path: string, email?: string, extraCookie?: string) {
    const locals: Record<string, any> = {};
    let memo: boolean | undefined;
    const cookies = [email && await cookie(email), extraCookie].filter(Boolean).join('; ');
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookies ? { cookie: cookies } : {} }),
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

describe('who sees the panels: free, Plus, Pro and admin, with the flags off, preview and on', () => {
    const VIEWERS = {
        free: {}, plus: { plus: PLUS_VIEWER }, pro: { pro: PRO_VIEWER }, admin: { adminAuthed: true },
        'plus and admin': { plus: PLUS_VIEWER, adminAuthed: true }, 'admin not verified': { adminAuthed: false },
    } as const;
    const sees = { free: false, plus: false, pro: true, admin: true, 'plus and admin': true, 'admin not verified': false } as const;
    test.each(['bball-lines', 'bball-props'])('%s', (flag) => {
        for (const [who, locals] of Object.entries(VIEWERS) as [keyof typeof VIEWERS, object][]) {
            FLAGS[flag] = 'off';
            expect(isFeatureEnabled(flag, { ...locals, preview: true }), `${who}, off`).toBe(false);
            FLAGS[flag] = 'preview';
            expect(isFeatureEnabled(flag, locals), `${who}, preview, no preview cookie`).toBe(false);
            expect(isFeatureEnabled(flag, { ...locals, preview: true }), `${who}, preview`).toBe(sees[who]);
            FLAGS[flag] = 'on';
            expect(isFeatureEnabled(flag, locals), `${who}, on`).toBe(sees[who]);
            expect(isFeatureEnabled(flag, { ...locals, flagOverrides: { [flag]: false } }), `${who}, on, toggled off`).toBe(false);
        }
    });
    test("the admin rule is the panels' alone: no Plus section or other flag opens for an admin by it", () => {
        FLAGS['gop-plus'] = 'on';
        expect(isFeatureEnabled('bball-war', { adminAuthed: true, preview: true }), 'a Plus section once Plus launched').toBe(false);
        expect(isFeatureEnabled('bball-war', { adminAuthed: true, preview: true, plus: PLUS_VIEWER })).toBe(true);
        FLAGS['pro-odds'] = 'preview';
        expect(isFeatureEnabled('pro-odds', { adminAuthed: true }), "the odds board's own flag: no preview, no board").toBe(false);
    });
});

describe('an admin counts as Pro for the panels, and that render is never shared', () => {
    test('flag on: an admin without Pro gets the panels, a no-store render, and skips Workers Caching', async () => {
        FLAGS['nba'] = 'on'; FLAGS['bball-lines'] = 'on'; FLAGS['bball-props'] = 'on';
        const a = await run(GAME, undefined, await adminCookie());
        expect(a.locals.adminAuthed).toBe(true);
        expect(a.locals.pro, 'no Pro cookie: no entitlement').toBeNull();
        expect(isFeatureEnabled('bball-lines', a.locals)).toBe(true);
        expect(isFeatureEnabled('bball-props', a.locals)).toBe(true);
        expect(a.res.headers.get('Cache-Control')).toBe('no-store');
        expect(a.cacheSets.at(-1), 'Workers Caching told not to store it').toBe(false);
        expect(skipsCache(new Request(`https://gameonpaper.com${GAME}`, { headers: { cookie: await adminCookie() } }))).toBe(true);
        // a forged admin cookie is no admin: no panels (any gop_admin cookie still skips the cache)
        const forged = await run(GAME, undefined, `${ADMIN_COOKIE}=v1.9999999999.deadbeef`);
        expect(forged.locals.adminAuthed).not.toBe(true);
        expect(isFeatureEnabled('bball-lines', forged.locals)).toBe(false);
    });
    test('the admin flag toggle: ?flags= turns a panel off for an admin, and on while its flag is off', async () => {
        FLAGS['nba'] = 'on'; FLAGS['bball-lines'] = 'on'; FLAGS['bball-props'] = 'off';
        const off = await run(`${GAME}?flags=bball-lines:off`, undefined, await adminCookie());
        expect(isFeatureEnabled('bball-lines', off.locals)).toBe(false);
        const on = await run(`${GAME}?flags=bball-props:on`, undefined, await adminCookie());
        expect(isFeatureEnabled('bball-props', on.locals)).toBe(true);
        expect(on.res.headers.get('Cache-Control')).toBe('no-store');
        // the same parameter from anyone else is inert
        const free = await run(`${GAME}?flags=bball-props:on`);
        expect(isFeatureEnabled('bball-props', free.locals)).toBe(false);
    });
    test('not widened: an admin without an entitlement is still sent from the Pro pages to /pricing', async () => {
        FLAGS['pro'] = 'on'; FLAGS['pro-odds'] = 'on';
        for (const path of ['/pro', '/pro/odds']) {
            const r = await run(path, undefined, await adminCookie());
            expect(r.locals.adminAuthed, path).toBe(true);
            expect(r.res.status, path).toBe(302);
            expect(r.res.headers.get('Location'), path).toMatch(/^\/pricing/);
        }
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
            const admin = await worker.fetch!(new Request(`https://gameonpaper.com${GAME}`, { headers: { cookie: await adminCookie() } }) as any,
                { PRO_COOKIE_SECRET: 'pro-secret' } as any, { exports: { Site: { fetch: site } } } as any);
            expect(await admin.text(), 'an admin: the uncached render').toBe('rendered');
            const kvGet = SESSION.get;
            SESSION.get = (async (k: string) => { if (k.startsWith('pro:ent:')) throw new Error('KV down'); return (kvGet as any)(k); }) as any;
            try { expect(await go('scout@example.edu'), 'KV down: the free page').toBe('site'); } finally { SESSION.get = kvGet; }
            expect(handle).toHaveBeenCalledTimes(2);
        } finally { F['bball-lines'] = was; }
    });
});

// ACC-2026-0367: the NFL game page's props panel ('nfl-props', NFL_PRO_FLAGS) is gated and cached like the basketball panels
describe("the NFL game page's Pro panel", () => {
    const NFL = '/nfl/game/401873094';
    test('an NFL game path, and only its own flags count there', () => {
        for (const p of [NFL, '/nfl/game/1/']) expect(isNflGamePath(p), p).toBe(true);
        for (const p of ['/nfl/game/1/card.png', '/nfl/team/2', '/game/401628374', GAME]) expect(isNflGamePath(p), p).toBe(false);
        expect(hasProPanels(NFL, (f) => f === 'nfl-props')).toBe(true);
        expect(hasProPanels(NFL, (f) => f === 'bball-props')).toBe(false);
        expect(hasProPanels(GAME, (f) => f === 'nfl-props')).toBe(false);
        expect(hasProPanels('/game/401628374', () => true), 'a CFB game page').toBe(false);
    });
    test('flag on: Pro gets locals.pro and a no-store render; free does not, and preview without the cookie asks nothing', async () => {
        FLAGS['nfl-props'] = 'on';
        const pro = await run(NFL, 'coach@example.edu');
        expect(pro.locals.pro).toMatchObject({ email: 'coach@example.edu' });
        expect(isFeatureEnabled('nfl-props', pro.locals)).toBe(true);
        expect(pro.res.headers.get('Cache-Control')).toBe('no-store');
        const free = await run(NFL, 'fan@example.com');
        expect(isFeatureEnabled('nfl-props', free.locals)).toBe(false);
        expect(free.res.headers.get('Cache-Control')).toBeNull();
        FLAGS['nfl-props'] = 'preview';
        sessionGets.length = 0;
        const notLive = await run(NFL, 'coach@example.edu');
        expect(notLive.locals.pro ?? null).toBeNull();
        expect(sessionGets, 'not live for this viewer: no entitlement read').toEqual([]);
    });
    test('Workers Caching: a Pro viewer on an NFL game page skips it only while the flag is on', async () => {
        const req = async (path: string, email?: string) => new Request(`https://gameonpaper.com${path}`, { headers: email ? { cookie: await cookie(email) } : {} });
        const isPro = async (h: string) => !!(await proOddsViewer(h, 'pro-secret'));
        FLAGS['nfl-props'] = 'preview';
        expect(await rendersForPro(await req(NFL, 'coach@example.edu'), isPro)).toBe(false);
        FLAGS['nfl-props'] = 'on';
        expect(await rendersForPro(await req(NFL, 'coach@example.edu'), isPro)).toBe(true);
        expect(await rendersForPro(await req(NFL, 'fan@example.com'), isPro), 'Plus alone').toBe(false);
        expect(await rendersForPro(await req('/game/401628374', 'coach@example.edu'), isPro), 'CFB').toBe(false);
    });
});
