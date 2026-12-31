import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// The preview switcher (utils/viewAs.ts) through the real middleware: who may pick which view, what each view's locals hold,
// and that it never grants, saves or caches anything.
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' })[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => ({ env: {} }));
// a browser that really holds Plus and Pro: a view must show the picked viewer, never this one
const real = { email: 'real@example.com', tier: 'program', expires: '2099-01-01', addons: ['portal'] };
const reads = { count: 0 };
vi.mock('../src/resources/pro', async (original) => ({
    ...await original<object>(),
    plusViewer: async () => { reads.count++; return real; },
    proOddsViewer: async () => { reads.count++; return real; },
    proSessionEmail: async () => { reads.count++; return real.email; },
    readEntitlement: async () => { reads.count++; return real; },
}));
const session = { authed: true, user: { user: 'boss', role: 'owner' } as { user: string; role: string } | undefined };
vi.mock('../src/utils/adminAuth', async (original) => ({
    ...await original<object>(),
    resolveAdminCookie: async (value: string) => (value === 'good' ? { ...session } : { authed: false }),
}));

import { onRequest } from '../src/middleware';
import { FLAGS } from '../src/features/flags/registry';
import { keyedRequest } from '../src/utils/cacheKey';
import { isFeaturePublic } from '../src/utils/features';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { parseChoice, SIM_EMAIL, VIEW_AS_COOKIE } from '../src/utils/viewAs';

let preview = '';
beforeAll(async () => { preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`; });
beforeEach(() => { reads.count = 0; session.user = { user: 'boss', role: 'owner' }; });
const ADMIN = 'gop_admin=good';
const pick = (v: string) => `${VIEW_AS_COOKIE}=${v}`;

async function visit(path: string, cookies: string[] = [], init: RequestInit = {}) {
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { ...init, headers: { cookie: cookies.join('; ') } }),
        locals: {}, cache: { set: vi.fn() },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    let target: string | undefined, rendered = false;
    const res: Response = await (onRequest as any)(ctx, async (to?: string) => {
        rendered = true; target = to;
        return new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } });
    });
    return { res, locals: ctx.locals as App.Locals, target, rendered, cache: ctx.cache };
}

describe('picking a view', () => {
    test('a switcher link keeps the choice and lands on the clean preview page', async () => {
        const { res, rendered } = await visit('/preview/nba/shots?season=2026&view_as=plus&view_menu=open', [preview, ADMIN]);
        expect([res.status, res.headers.get('Location'), res.headers.get('Cache-Control'), rendered])
            .toEqual([302, '/preview/nba/shots?season=2026', 'no-store', false]);
        expect(res.headers.get('Set-Cookie')).toMatch(/^gop_view=plus\.open; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
    });

    test('one half of the choice keeps the other; an unknown value and "off" never open anything', async () => {
        const cookie = async (q: string, held: string) => (await visit(`/preview/?${q}`, [preview, pick(held)])).res.headers.get('Set-Cookie')?.split(';')[0];
        expect(await cookie('view_menu=open', 'plus.today')).toBe('gop_view=plus.open');
        expect(await cookie('view_as=pro', 'plus.open')).toBe('gop_view=pro.open');
        expect(await cookie('view_as=root', '')).toBe('gop_view=free.today');
        expect(await cookie('view_as=off', 'plus.open')).toBe('gop_view=');
    });

    test('without the preview cookie the link sets nothing', async () => {
        const { res } = await visit('/preview/?view_as=pro', [pick('pro.open')]);
        expect([res.status, res.headers.get('Set-Cookie')]).toEqual([302, null]);
    });

    test('the parameters reach the middleware on the preview surface, and key nothing elsewhere', () => {
        const keyed = (path: string) => new URL(keyedRequest(new Request(`https://gameonpaper.com${path}?view_as=pro&view_menu=open`)).url).search;
        expect(keyed('/preview/nba/shots')).toBe('?view_as=pro&view_menu=open');
        expect(keyed('/preview')).toBe('?view_as=pro&view_menu=open');
        expect(keyed('/nba/shots')).toBe('');
        expect(keyed('/previewer')).toBe('');
    });

    test('a cookie that is not a choice is none', () => {
        for (const raw of [null, '', 'plus', 'plus.', 'root.open', 'plus.open.x', 'admin.all']) expect(parseChoice(raw)).toBeNull();
    });
});

describe('who may pick what', () => {
    const viewFor = async (cookies: string[], path = '/preview/nba/shots') => (await visit(path, cookies)).locals.viewAs;

    test('a visitor with the cookie alone, or a forged admin cookie, has no view', async () => {
        for (const cookies of [[pick('pro.open')], [pick('admin.open'), 'gop_admin=forged']]) {
            const { locals } = await visit('/nba/scoreboard', cookies);
            expect(locals.viewAs).toBeUndefined();
            expect(locals.flagOverrides).toBeUndefined();
            expect([locals.adminAuthed ?? false, locals.pro ?? null]).toEqual([false, null]);
        }
    });

    test('a preview link alone gets the free view, whatever its cookie says', async () => {
        for (const v of ['free', 'plus', 'pro', 'admin']) {
            expect(await viewFor([preview, pick(`${v}.open`)])).toMatchObject({ view: 'free', menu: 'open', allowed: ['free'] });
        }
    });

    test('Pro is the owner\'s; another admin asking for it gets the free view', async () => {
        session.user = { user: 'staff', role: 'admin' };
        expect(await viewFor([preview, ADMIN, pick('plus.today')])).toMatchObject({ view: 'plus', allowed: ['free', 'plus', 'admin'] });
        expect(await viewFor([preview, ADMIN, pick('pro.today')])).toMatchObject({ view: 'free' });
        session.user = undefined; // the shared login
        expect(await viewFor([preview, ADMIN, pick('pro.today')])).toMatchObject({ view: 'free' });
    });

    test('nothing picked: the preview is as it was, with the switcher\'s state beside it', async () => {
        const { locals } = await visit('/preview/nba/shots?season=2026', [preview, ADMIN]);
        expect(locals.viewAs).toEqual({ view: null, menu: 'today', allowed: ['free', 'plus', 'pro', 'admin'], here: '/nba/shots?season=2026', own: false });
        expect([locals.flagOverrides, locals.adminAuthed, locals.adminPlus]).toEqual([undefined, true, true]);
    });

    test('/admin keeps the real session', async () => {
        const { locals, res } = await visit('/admin', [preview, ADMIN, pick('free.today')]);
        expect([locals.viewAs, locals.adminAuthed, res.status]).toEqual([undefined, true, 200]);
    });
});

describe('what each view sees', () => {
    const go = (view: string, path: string, init?: RequestInit) => visit(path, [preview, ADMIN, pick(view)], init);
    const BOARD = '/preview/year/2025/teams/drive-efficiency';

    test('free: the teaser on a Plus board, no session of any kind, and the browser\'s own subscription is never read', async () => {
        const { locals, rendered } = await go('free.today', BOARD);
        expect(rendered).toBe(true);
        expect([locals.plusTeaser, locals.plus, locals.adminAuthed, locals.adminPlus, locals.adminUser]).toEqual([true, null, false, false, undefined]);
        const pro = await go('free.today', '/preview/pro/odds');
        expect([pro.res.status, pro.res.headers.get('Location')]).toEqual([302, '/preview/pricing']);
        expect(reads.count).toBe(0);
    });

    test('Plus: the whole board as nobody\'s account, and Pro stays closed', async () => {
        const { locals } = await go('plus.today', BOARD);
        expect(locals.plus).toEqual({ email: SIM_EMAIL, expires: '2099-01-01', tier: 'plus' });
        expect([locals.plusTeaser, locals.adminAuthed]).toEqual([undefined, false]);
        expect((await go('plus.today', '/preview/pro/odds')).res.headers.get('Location')).toBe('/preview/pricing');
        expect(reads.count).toBe(0);
    });

    test('Pro: the Professional tier with no add-on, and everything in Plus', async () => {
        expect((await go('pro.today', '/preview/pro/odds')).locals.pro).toEqual({ email: SIM_EMAIL, expires: '2099-01-01', tier: 'pro', addons: [] });
        expect((await go('pro.today', BOARD)).locals.plus?.tier).toBe('pro');
        expect((await go('pro.today', '/preview/pro/portal')).res.headers.get('Location')).toBe('/preview/pricing');
        expect((await go('pro.today', '/preview/nfl/game/401772510')).locals.pro?.tier).toBe('pro');
        expect((await go('plus.today', '/preview/nfl/game/401772510')).locals.pro).toBeNull();
        expect(reads.count).toBe(0);
    });

    test('admin: the real session, reading Plus pages whole', async () => {
        const { locals } = await go('admin.today', BOARD);
        expect([locals.adminAuthed, locals.adminPlus, locals.adminUser?.user]).toEqual([true, true, 'boss']);
    });

    test('the menu choice: today shows no preview link, "everything open" shows every one but the task bar', async () => {
        const open = async (v: string) => {
            const { locals } = await go(v, '/preview/');
            return Object.keys(FLAGS).filter((name) => FLAGS[name] === 'preview' && isFeaturePublic(name, locals));
        };
        expect((await open('free.today')).sort()).toEqual(['gop-plus', 'plus-teasers', 'pro'].filter((n) => FLAGS[n] === 'preview').sort());
        expect((await open('free.open')).sort()).toEqual(Object.keys(FLAGS).filter((n) => FLAGS[n] === 'preview' && !['task-navigation', 'site-menu'].includes(n)).sort());
        expect((await open('free.new')).sort()).toEqual([...await open('free.open'), 'site-menu'].sort());
    });

    test('an admin\'s own ?flags= still wins', async () => {
        expect((await go('admin.open', '/preview/?flags=gop-plus:off')).locals.flagOverrides?.['gop-plus']).toBe(false);
    });

    test('every render is uncacheable', async () => {
        for (const v of ['free.today', 'plus.open', 'pro.open', 'admin.open']) for (const path of [BOARD, '/nba/scoreboard']) {
            const { res, cache } = await go(v, path);
            expect(res.headers.get('Cache-Control'), v + path).toBe('no-store');
            expect(cache.set).toHaveBeenLastCalledWith(false);
        }
    });
});

describe('a view saves, buys and downloads nothing', () => {
    test.each(['free', 'plus', 'pro'])('%s', async (view) => {
        const cookies = [preview, ADMIN, pick(`${view}.open`)];
        for (const [path, method] of [
            ['/billing/checkout', 'POST'], ['/billing/portal', 'GET'], ['/account/export', 'GET'], ['/preview/billing/portal/', 'GET'],
            ['/pricing', 'POST'], ['/report-error', 'POST'], ['/api/push', 'POST'], ['/account/profile', 'POST'], ['/plus/api/teams', 'PUT'], ['/plus/api/teams', 'GET'],
            ['/plus/export/cfb/401520150/plays.csv', 'GET'], ['/pro/file/pro/2025/players/1.pdf', 'GET'], ['/pro/export', 'GET'], ['/pro/board', 'GET'],
            ['/preview/pro/file/pro/2025/players/1.pdf', 'GET'],
        ]) {
            const { res, rendered } = await visit(path, cookies, { method });
            expect([path, res.status, rendered]).toEqual([path, 403, false]);
        }
        expect(reads.count).toBe(0);
        expect((await visit('/api/client-log', cookies, { method: 'POST' })).rendered).toBe(true);
        expect((await visit('/pro/logout', cookies, { method: 'POST' })).res.status).not.toBe(403); // signing out is still real
    });

    test('an account page keeps the reader\'s own account, and says so', async () => {
        const { locals, rendered } = await visit('/preview/account', [preview, ADMIN, pick('plus.open')]);
        expect(rendered).toBe(true);
        expect([locals.viewAs?.own, locals.adminAuthed, locals.plus]).toEqual([true, true, undefined]);
    });

    test('the admin view, and no view, act as the admin always could', async () => {
        for (const cookies of [[preview, ADMIN], [preview, ADMIN, pick('admin.open')]]) {
            expect((await visit('/billing/checkout', cookies, { method: 'POST' })).rendered).toBe(true);
        }
    });
});

test('a page count sent from a view does not read the subscriber this browser is signed in as', async () => {
    const { POST } = await import('../src/pages/api/client-log');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    const send = (locals: object) => (POST as any)({ locals, request: new Request('https://gameonpaper.com/api/client-log', {
        method: 'POST', headers: { cookie: 'gop_pro=x', 'user-agent': 'Mozilla/5.0' }, body: JSON.stringify({ type: 'feature', name: 'Share', path: '/' }) }) });
    await send({ viewAs: { view: 'free', menu: 'today', allowed: ['free'], here: '/', own: false } });
    expect(reads.count).toBe(0);
    await send({});
    expect(reads.count).toBeGreaterThan(0);
    vi.unstubAllGlobals();
});
