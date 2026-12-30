/**
 * Feature and funnel events end to end: the browser's track() (utils/track.ts) through POST /api/client-log, where the
 * row gets the signed-in customer's plan from the session and nothing else about them; and the two events the server
 * counts itself, 'Sign In' (proSignInResponse) and 'Flag Preview Opened' (the middleware's /preview surface).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret', GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'http://py' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv } from './helpers/memKV';
import { POST } from '../src/pages/api/client-log';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { onRequest } from '../src/middleware';
import { proSignInResponse } from '../src/resources/pro';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { createCollector, gopStorage } from '../src/utils/telemetry';
import { track } from '../src/utils/track';

const kv = memEnv.SESSION;
let n = 0;

/** Send one event; the row that reached the ingest, or null when none did. */
async function log(body: unknown, cookie?: string) {
    const sent: any[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => { sent.push(JSON.parse(String(init?.body))); return new Response('{}'); });
    const waits: Promise<unknown>[] = [];
    const res = await POST({
        request: new Request('https://gameonpaper.com/api/client-log', {
            method: 'POST', body: JSON.stringify(body),
            // a fresh address each call: the route's per-IP bucket is module state
            headers: { 'content-type': 'application/json', 'user-agent': 'UA', 'cf-connecting-ip': `10.0.0.${++n}`, ...(cookie ? { cookie } : {}) },
        }),
        locals: { cfContext: { waitUntil: (p: Promise<unknown>) => waits.push(p) } },
    } as any) as Response;
    await Promise.all(waits);
    return { status: res.status, row: sent[0]?.events?.[0]?.row ?? null };
}
const session = async (email: string) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`;
const ent = (tier: string, days: number) => JSON.stringify({ tier, expires: new Date(Date.now() + days * 86_400_000).toISOString() });

beforeEach(() => kv.m.clear());
afterEach(() => vi.restoreAllMocks());

test("a script error is logged; the browser's harmless resize notice is not", async () => {
    expect((await log({ type: 'js_error', name: 'TypeError: x is undefined', value: 'at y', path: '/nba' })).row).not.toBeNull();
    expect(await log({ type: 'js_error', name: 'ResizeObserver loop completed with undelivered notifications.', value: '', path: '/nba/game/1' })).toEqual({ status: 200, row: null });
});

describe('POST /api/client-log, a feature event', () => {
    test('no session: counted as free, with no ip or user agent', async () => {
        expect(await log({ type: 'feature', name: 'Paywall Seen', path: '/year/2025/teams/turnover-luck' })).toEqual({
            status: 200, row: { type: 'feature:free', tier: 'free', name: 'Paywall Seen', value: null, path: '/year/2025/teams/turnover-luck', game_id: null, ua: null, ip: null },
        });
    });

    test('a signed-in customer is counted under their live plan; the address stays out of the row', async () => {
        await kv.put('pro:ent:fan@example.com', ent('plus', 30));
        await kv.put('pro:ent:coach@example.edu', ent('program', 30));
        const plus = await log({ type: 'feature', name: 'Plus Export', path: '/game/401', game_id: '401' }, await session('fan@example.com'));
        expect(plus.row.type).toBe('feature:plus');
        expect(plus.row.tier).toBe('plus');
        expect(JSON.stringify(plus.row)).not.toContain('fan@');
        expect((await log({ type: 'feature', name: 'Share Card', path: '/pro' }, await session('coach@example.edu'))).row.type).toBe('feature:program');
    });

    test('a lapsed plan, a session with none, and a forged cookie are free', async () => {
        await kv.put('pro:ent:old@example.com', ent('plus', -1));
        for (const cookie of [await session('old@example.com'), await session('nobody@example.com'), `${PRO_COOKIE}=v1.9999999999.Zm9v.bad`]) {
            expect((await log({ type: 'feature', name: 'Share Card', path: '/' }, cookie)).row.type).toBe('feature:free');
        }
    });

    test('the evidence job\'s loads (the skip rule\'s cookie) are not counted', async () => {
        expect(await log({ type: 'feature', name: 'Paywall Seen', path: '/preview/year/2025/teams/turnover-luck' }, 'gop_evidence=x')).toEqual({ status: 200, row: null });
    });

    test('a crawler that runs the page\'s scripts is not counted', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
        const res = await POST({
            request: new Request('https://gameonpaper.com/api/client-log', {
                method: 'POST', body: JSON.stringify({ type: 'feature', name: 'Paywall Seen', path: '/year/2025/teams/turnover-luck' }),
                headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'cf-connecting-ip': '10.9.9.9' },
            }),
            locals: {},
        } as any) as Response;
        expect(res.status).toBe(200);
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('an unknown name is refused; a web vital still keeps its user agent and ip', async () => {
        expect(await log({ type: 'feature', name: 'Anything Else', path: '/' })).toEqual({ status: 400, row: null });
        expect(await log({ type: 'feature', name: 'Sign In', path: '/pro/auth' })).toEqual({ status: 400, row: null }); // the server's to count
        const vital = await log({ type: 'web_vital', name: 'LCP', value: 1200, path: '/' });
        expect(vital.row).toMatchObject({ type: 'web_vital', ua: 'UA' });
        expect(vital.row.ip).toMatch(/^10\.0\.0\./);
    });
});

describe('track (utils/track.ts)', () => {
    const browser = (webdriver = false) => {
        const plausible = vi.fn();
        const sendBeacon = vi.fn((_url: string, _body: Blob) => true);
        vi.stubGlobal('window', { plausible });
        vi.stubGlobal('navigator', { webdriver, sendBeacon });
        vi.stubGlobal('location', { pathname: '/nfl/game/401772510' });
        return { plausible, sendBeacon };
    };
    afterEach(() => vi.unstubAllGlobals());

    test('one Plausible event and one client-log beacon, with the path and game id and nothing else', async () => {
        const b = browser();
        track('Checkout Started', { plan: 'plus' });
        expect(b.plausible).toHaveBeenCalledWith('Checkout Started', { props: { plan: 'plus' } });
        expect(b.sendBeacon.mock.calls[0][0]).toBe('/api/client-log');
        expect(JSON.parse(await b.sendBeacon.mock.calls[0][1].text())).toEqual({ type: 'feature', name: 'Checkout Started', path: '/nfl/game/401772510', game_id: '401772510' });
    });

    test('an automated browser sends nothing; a page without Plausible still logs; a throw stays inside', () => {
        const auto = browser(true);
        track('Share Card');
        expect(auto.plausible).not.toHaveBeenCalled();
        expect(auto.sendBeacon).not.toHaveBeenCalled();
        const b = browser();
        vi.stubGlobal('window', {});
        track('Share Card');
        expect(b.sendBeacon).toHaveBeenCalledTimes(1);
        vi.stubGlobal('navigator', {});
        expect(() => track('Share Card')).not.toThrow();
    });
});

describe('the events the server counts', () => {
    const plus = { preview: true } as App.Locals;
    const signIn = async (email: string, cookie?: string) => {
        const c = createCollector();
        const res = await gopStorage.run(c, () => proSignInResponse(email, 'pro-secret', 'https://gameonpaper.com/pro/auth', plus, undefined, cookie));
        return { res, rows: c.events.map((e) => e.row) };
    };

    test('Sign In: one row under the customer\'s plan, and no new cookie', async () => {
        await kv.put('pro:ent:fan@example.com', ent('plus', 30));
        const { res, rows } = await signIn('fan@example.com');
        expect(rows).toEqual([{ type: 'feature:plus', tier: 'plus', name: 'Sign In', value: null, path: '/pro/auth', game_id: null, ua: null, ip: null }]);
        expect(res.headers.getSetCookie().map((c) => c.split('=')[0])).toEqual([PRO_COOKIE]);
        expect((await signIn('nobody@example.com')).rows[0].type).toBe('feature:free');
    });

    test('Sign In: with \'gop-plus\' off, a failed plan read counts as free and the sign-in still answers', async () => {
        vi.spyOn(kv, 'get').mockRejectedValue(new Error('KV down'));
        const c = createCollector();
        const res = await gopStorage.run(c, () => proSignInResponse('fan@example.com', 'pro-secret', 'https://gameonpaper.com/pro/auth', {} as App.Locals));
        expect(res.status).toBe(303);
        expect(c.events.map((e) => e.row.type)).toEqual(['feature:free']);
    });

    test('Sign In: the journey\'s and the evidence job\'s sign-ins (the skip rule\'s cookie) are not counted', async () => {
        await kv.put('pro:ent:fan@example.com', ent('plus', 30));
        expect((await signIn('fan@example.com', 'gop_evidence=x; gop_preview=y')).rows).toEqual([]);
    });

    /** The rows the middleware ships for one request: `next` answers as the page would. */
    async function through(path: string, cookie: string, page: () => Response) {
        const sent: any[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => { sent.push(...JSON.parse(String(init?.body)).events); return new Response('{}'); });
        const waits: Promise<unknown>[] = [];
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: { cookie } }),
            locals: { cfContext: { waitUntil: (p: Promise<unknown>) => waits.push(p) } },
            cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        await (onRequest as any)(ctx, async () => page());
        await Promise.all(waits);
        return sent.filter((e) => e.table === 'client_event').map((e) => e.row);
    }
    const html = () => new Response('<html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });

    test('Flag Preview Opened: one row for a page of the /preview surface, none for a public page, a file or the evidence job', async () => {
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        expect(await through('/preview/rankings', preview, html)).toEqual([
            { type: 'feature:free', tier: 'free', name: 'Flag Preview Opened', value: null, path: '/preview/rankings', game_id: null, ua: null, ip: null },
        ]);
        expect(await through('/rankings', preview, html)).toEqual([]);
        expect(await through('/preview/rankings', preview, () => new Response('a,b', { headers: { 'content-type': 'text/csv' } }))).toEqual([]);
        expect(await through('/preview/rankings', preview, () => new Response('gone', { status: 404, headers: { 'content-type': 'text/html' } }))).toEqual([]);
        expect(await through('/preview/rankings', `${preview}; gop_evidence=x`, html)).toEqual([]);
    });
});
