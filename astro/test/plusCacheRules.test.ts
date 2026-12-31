/**
 * NM-0119, the Plus caching rules for when 'gop-plus' turns on: the data a Plus render reads is held per isolate, never
 * the HTML; the entitlement is still checked on every request (its two KV rows held PLUS_VIEWER_TTL_MS, dropped at once
 * by a write in the isolate); a signed-in visitor without Plus gets the shared cached page; nothing a Plus viewer sees
 * is ever stored where an unentitled viewer can read it; and with the flag off nothing changes. In-memory KV, no network.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret', PYTHON_HTTP_TOKEN: 'test', SDV_AUTH_TOKEN: 'test' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ ...(await import('./stubs/cloudflare-workers')), env: (await import('./helpers/memKV')).memEnv, cache: {} }));
const fetches = vi.hoisted(() => [] as string[]);
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    // the Data API: /v1/meta lists no stamps (unversioned keys), every table answers one row
    wrappedFetch: async (url: string) => {
        fetches.push(String(url));
        if (!String(url).startsWith('https://data.sportsdataverse.org/')) throw new Error(`unexpected fetch in test: ${url}`);
        const big = /[?&]big=(\d+)/.exec(String(url));
        const body = String(url).endsWith('/meta') ? { datasets: {} } : { data: [big ? { pad: 'x'.repeat(Number(big[1])) } : { team_id: 2 }] };
        return new Response(JSON.stringify(body), { status: 200 });
    },
}));

import { memEnv, memKV, SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { rendersForPlus, skipsCache } from '../src/utils/cacheKey';
import { METRIC_YEAR } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { clearPlusViewerMemo, deleteEntitlement, forgetPlusViewer, KV_MEMO, plusViewer, PLUS_VIEWER_TTL_MS, signOutEverywhere, updateEntitlement } from '../src/resources/pro';
import { clearPayloadMemo, PAYLOAD_MEMO_MAX_CHARS, payloadMemoStats, retrieveRowsFrom } from '../src/resources/sdv';
import { createCollector, gopStorage } from '../src/utils/telemetry';
import { leagueSource } from '../src/utils/league';

const DAY = 86_400_000;
const row = (tier: string) => JSON.stringify({ tier, expires: new Date(Date.now() + 30 * DAY).toISOString() });
const SDV = memKV();
memEnv.SDV_API_CACHE = SDV;
const sessionGets: string[] = [];
const sdvGets: string[] = [];
const get = SESSION.get.bind(SESSION);
SESSION.get = (async (k: string, ...rest: any[]) => { sessionGets.push(k); return (get as any)(k, ...rest); }) as any;
const sdvGet = SDV.get.bind(SDV);
SDV.get = (async (k: string, ...rest: any[]) => { sdvGets.push(k); return (sdvGet as any)(k, ...rest); }) as any;

const cookie = async (email: string) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`;
const flags = { 'gop-plus': FLAGS['gop-plus'], nba: FLAGS['nba'] };

beforeEach(async () => {
    SESSION.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    SDV.m.clear();
    clearPlusViewerMemo();
    clearPayloadMemo();
    sessionGets.length = 0; sdvGets.length = 0; fetches.length = 0;
    await SESSION.put('pro:ent:fan@example.com', row('plus'));
    await SESSION.put('pro:ent:coach@example.edu', row('analyst'));
    await SESSION.put('pro:ent:free@example.com', JSON.stringify({ tier: 'plus', expires: new Date(Date.now() - DAY).toISOString() }));
});
afterEach(() => {
    vi.useRealTimers();
    FLAGS['gop-plus'] = flags['gop-plus'];
    FLAGS['nba'] = flags.nba;
});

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

test('the leaders boards (ACC-2026-0450): once Plus is on their all-time views skip the shared cache, and one season of the other two does not', () => {
    const names = ['gop-plus', 'team-leaders', 'special-teams-leaders', 'coach-all-time'] as const;
    const was = names.map((n) => FLAGS[n]);
    const skips = (p: string) => skipsCache(new Request(`https://gameonpaper.com${p}`));
    // Team Leaders is Plus in every view since owner 2026-12-31
    const PLUS = ['/leaders/teams', '/leaders/teams?season=2025', '/leaders/teams?view=programs', '/leaders/special-teams?view=punting', '/coaches/pace?view=seasons', '/coaches/pace', '/year/2024/coaches/splits'];
    const FREE = ['/leaders/special-teams?season=2025', `/year/${METRIC_YEAR}/coaches/splits`];
    try {
        for (const n of names) FLAGS[n] = 'on';
        for (const lg of ['', '/nfl']) {
            for (const p of PLUS) expect(skips(lg + p), lg + p).toBe(true);
            for (const p of FREE) expect(skips(lg + p), lg + p).toBe(false);
        }
        FLAGS['gop-plus'] = 'off';
        for (const p of [...PLUS, ...FREE]) expect(skips(p), p).toBe(false);
    } finally { names.forEach((n, i) => { FLAGS[n] = was[i]; }); }
});

describe('the entitlement read, held per isolate', () => {
    test('two KV reads per signed-in visitor per PLUS_VIEWER_TTL_MS, then read again; the check itself runs every time', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const c = await cookie('fan@example.com');
        for (let i = 0; i < 5; i++) expect(await plusViewer(c, 'pro-secret')).toMatchObject({ email: 'fan@example.com', tier: 'plus' });
        expect(sessionGets.sort()).toEqual(['pro:ent:fan@example.com', 'pro:since:fan@example.com']);
        vi.setSystemTime(Date.now() + PLUS_VIEWER_TTL_MS);
        await plusViewer(c, 'pro-secret');
        expect(sessionGets.length).toBe(4);
        // the held row is re-checked against the clock on every request: an expiry inside the window still lapses
        await SESSION.put('pro:ent:fan@example.com', JSON.stringify({ tier: 'plus', expires: new Date(Date.now() + 1000).toISOString() }));
        clearPlusViewerMemo();
        expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        vi.setSystemTime(Date.now() + 2000);
        expect(await plusViewer(c, 'pro-secret')).toBeNull();
        expect(PLUS_VIEWER_TTL_MS).toBeLessThanOrEqual(15_000);  // a refund revokes now (owner 2026-12-07): keep it small
    });

    test('a refund or revoke written in this isolate is seen on the very next request', async () => {
        const c = await cookie('fan@example.com');
        expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        await updateEntitlement('fan@example.com', () => null);  // the webhook's refund path
        expect(await plusViewer(c, 'pro-secret')).toBeNull();
        await SESSION.put('pro:ent:coach@example.edu', row('analyst'));
        const coach = await cookie('coach@example.edu');
        expect(await plusViewer(coach, 'pro-secret')).not.toBeNull();
        await deleteEntitlement('coach@example.edu');
        expect(await plusViewer(coach, 'pro-secret')).toBeNull();
    });

    test('a write in another isolate lapses within PLUS_VIEWER_TTL_MS; "sign out everywhere" here is immediate', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const c = await cookie('fan@example.com');
        expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        await SESSION.delete('pro:ent:fan@example.com');  // another isolate's refund: this copy cannot see it yet
        expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        vi.setSystemTime(Date.now() + PLUS_VIEWER_TTL_MS);
        expect(await plusViewer(c, 'pro-secret')).toBeNull();
        await SESSION.put('pro:ent:fan@example.com', row('plus'));
        clearPlusViewerMemo();
        expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        await signOutEverywhere('fan@example.com', Math.floor(Date.now() / 1000) + 1);
        expect(await plusViewer(c, 'pro-secret')).toBeNull();
    });

    test('a failed read is never held: it rejects, and the next request asks KV again', async () => {
        const c = await cookie('fan@example.com');
        let down = true;
        SESSION.get = (async (k: string, ...rest: any[]) => { sessionGets.push(k); if (down && k.startsWith('pro:ent:')) throw new Error('KV down'); return (get as any)(k, ...rest); }) as any;
        try {
            await expect(plusViewer(c, 'pro-secret')).rejects.toThrow('KV down');
            down = false;
            expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        } finally {
            SESSION.get = (async (k: string, ...rest: any[]) => { sessionGets.push(k); return (get as any)(k, ...rest); }) as any;
        }
    });
});

describe('the entitlement copy\'s bounds', () => {
    test('a read that started before a write in this isolate never stores the row the write replaced', async () => {
        const c = await cookie('fan@example.com');
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        let read!: () => void;
        const readDone = new Promise<void>((r) => { read = r; });
        let held = false;
        // only the first entitlement read waits: the refund's own read-merge-write must not
        SESSION.get = (async (k: string, ...rest: any[]) => {
            const v = await (get as any)(k, ...rest);
            if (k.startsWith('pro:ent:') && !held) { held = true; read(); await gate; }
            return v;
        }) as any;
        try {
            const inFlight = plusViewer(c, 'pro-secret');  // reads the Plus row, then waits
            await readDone;
            await updateEntitlement('fan@example.com', () => null);  // a refund lands meanwhile
            release();
            expect(await inFlight, 'that request saw the row as it read it').not.toBeNull();
        } finally {
            SESSION.get = (async (k: string, ...rest: any[]) => { sessionGets.push(k); return (get as any)(k, ...rest); }) as any;
        }
        expect(await plusViewer(c, 'pro-secret'), 'the next request: revoked').toBeNull();
    });

    test('an account move or deletion (resources/account.ts deletes the rows itself) drops the held reads at once', async () => {
        const c = await cookie('fan@example.com');
        expect(await plusViewer(c, 'pro-secret')).not.toBeNull();
        await SESSION.delete('pro:ent:fan@example.com');
        expect(await plusViewer(c, 'pro-secret'), 'held: KV is not read again within the TTL').not.toBeNull();
        forgetPlusViewer('fan@example.com');
        expect(await plusViewer(c, 'pro-secret')).toBeNull();
    });

    test('at most KV_MEMO.max keys, the oldest dropped first', async () => {
        const was = KV_MEMO.max;
        KV_MEMO.max = 4;
        try {
            const first = await cookie('fan@example.com');
            await plusViewer(first, 'pro-secret');  // since + ent: 2 keys
            await plusViewer(await cookie('v1@example.com'), 'pro-secret');  // since + ent: 4
            sessionGets.length = 0;
            await plusViewer(first, 'pro-secret');
            expect(sessionGets, 'all four held').toEqual([]);
            await plusViewer(await cookie('v2@example.com'), 'pro-secret');  // two more keys drop the two oldest, fan's
            sessionGets.length = 0;
            await plusViewer(first, 'pro-secret');
            expect(sessionGets.sort(), 'evicted: read again').toEqual(['pro:ent:fan@example.com', 'pro:since:fan@example.com']);
        } finally { KV_MEMO.max = was; }
    });
});

describe('which requests render uncached (worker.ts)', () => {
    const req = async (path: string, email?: string, method = 'GET') =>
        new Request(`https://gameonpaper.com${path}`, { method, headers: email ? { cookie: await cookie(email) } : {} });
    const asks: string[] = [];
    const isPlus = async (h: string) => { asks.push(h); return !!(await plusViewer(h, 'pro-secret')); };

    test("flag off: today's routing exactly, and no entitlement read", async () => {
        asks.length = 0;
        for (const state of ['preview', 'off'] as const) {
            FLAGS['gop-plus'] = state;
            for (const email of [undefined, 'fan@example.com', 'free@example.com']) {
                const r = await req('/nba/team/2', email);
                expect(skipsCache(r)).toBe(false);
                expect(await rendersForPlus(r, isPlus)).toBe(false);
            }
        }
        expect(asks).toEqual([]);
        expect(sessionGets).toEqual([]);
    });

    test('flag on: only a Plus viewer on a basketball page renders uncached; anyone else gets the shared copy', async () => {
        FLAGS['gop-plus'] = 'on';
        expect(await rendersForPlus(await req('/nba/team/2', 'fan@example.com'), isPlus)).toBe(true);
        expect(await rendersForPlus(await req('/wbb/players/1', 'coach@example.edu'), isPlus), 'Pro includes Plus').toBe(true);
        asks.length = 0;
        expect(await rendersForPlus(await req('/nba/team/2'), isPlus), 'anonymous').toBe(false);
        expect(await rendersForPlus(await req('/team/2', 'fan@example.com'), isPlus), 'a football page').toBe(false);
        expect(await rendersForPlus(await req('/nba/team/2', 'fan@example.com', 'POST'), isPlus)).toBe(false);
        expect(asks, 'no cookie, no basketball path, no GET: never asked').toEqual([]);
        expect(await rendersForPlus(await req('/nba/team/2', 'free@example.com'), isPlus), 'lapsed: the free page').toBe(false);
        expect(await rendersForPlus(await req('/nba/team/2', 'nobody@example.com'), isPlus), 'no row').toBe(false);
        const forged = new Request('https://gameonpaper.com/nba/team/2', { headers: { cookie: `${PRO_COOKIE}=forged` } });
        expect(await rendersForPlus(forged, isPlus)).toBe(false);
        // the basketball cookie rule left skipsCache: its synchronous answer is no longer "every cookie skips"
        expect(skipsCache(await req('/nba/team/2', 'fan@example.com'))).toBe(false);
    });
});

describe('the no-leak rule', () => {
    test('a Plus render is no-store and reads through the data copy; any other render is cacheable and never sees Plus', async () => {
        FLAGS['gop-plus'] = 'on';
        FLAGS['nba'] = 'on';
        const plus = await run('/nba/team/2', 'fan@example.com');
        expect(plus.locals.plus).toMatchObject({ email: 'fan@example.com' });
        expect(plus.res.headers.get('Cache-Control')).toBe('no-store');
        expect(plus.cacheSets.at(-1), 'Workers Caching told not to store it').toBe(false);
        expect(plus.memo).toBe(true);
        for (const email of [undefined, 'free@example.com', 'nobody@example.com']) {
            const free = await run('/nba/team/2', email);
            expect(free.locals.plus ?? null, String(email)).toBeNull();
            expect(free.res.headers.get('Cache-Control'), String(email)).toBeNull();  // the shared copy: a render without Plus
            expect(free.cacheSets, String(email)).not.toContain(false);
            expect(free.memo ?? false, String(email)).toBe(false);
        }
    });

    test('a viewer refunded in this isolate gets a cacheable free render on the next request, never the Plus one', async () => {
        FLAGS['gop-plus'] = 'on';
        FLAGS['nba'] = 'on';
        expect((await run('/nba/team/2', 'fan@example.com')).locals.plus).toBeTruthy();
        await updateEntitlement('fan@example.com', () => null);
        const after = await run('/nba/team/2', 'fan@example.com');
        expect(after.locals.plus).toBeNull();
        expect(after.memo ?? false).toBe(false);
    });

    test('a gated page still sends an unentitled viewer to the Plus card, no-store', async () => {
        FLAGS['gop-plus'] = 'on';
        const { res } = await run('/year/2025/teams/deserved-wins', 'free@example.com');
        expect(res.status).toBe(302);
        expect(res.headers.get('Location')).toBe('/pricing#plus');
        expect(res.headers.get('Cache-Control')).toBe('no-store');
    });

    test("flag off: a subscriber's basketball render is today's, cacheable, with no KV read and no data copy", async () => {
        FLAGS['gop-plus'] = 'preview';
        FLAGS['nba'] = 'on';
        const r = await run('/nba/team/2', 'fan@example.com');
        expect(r.locals.plus).toBeUndefined();
        expect(r.res.headers.get('Cache-Control')).toBeNull();
        expect(r.memo ?? false).toBe(false);
        expect(sessionGets).toEqual([]);
    });
});

describe('the data copy a Plus render reads (resources/sdv.ts)', () => {
    const source = leagueSource('nba');
    const read = (ttl: number | ((c: any) => number) = 3600) => retrieveRowsFrom(source, 'team_box', { season: '2026', team_id: '2' }, ttl);
    const asPlus = <T>(fn: () => Promise<T>) => gopStorage.run({ ...createCollector(), payloadMemo: true }, fn);
    const tableGets = () => sdvGets.filter((k) => !k.startsWith('sdv-meta'));

    test('the same key and rows as SDV_API_CACHE; a Plus render reads KV once per key, any other render every time', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        expect(await read()).toEqual([{ team_id: 2 }]);  // the live read, stored in KV as before
        expect(fetches.filter((u) => !u.endsWith('/meta')).length).toBe(1);
        sdvGets.length = 0;
        for (let i = 0; i < 3; i++) expect(await asPlus(() => read())).toEqual([{ team_id: 2 }]);
        expect(tableGets().length, 'one KV read, then the copy').toBe(1);
        for (let i = 0; i < 2; i++) expect(await read()).toEqual([{ team_id: 2 }]);
        expect(tableGets().length, 'outside a Plus render: KV every time, as before').toBe(3);
        // held at most a minute, and at most half the read's own TTL
        vi.setSystemTime(Date.now() + 60_000);
        await asPlus(() => read());
        expect(tableGets().length).toBe(4);
        clearPayloadMemo();
        sdvGets.length = 0;
        await asPlus(() => read(60));
        vi.setSystemTime(Date.now() + 29_000);
        await asPlus(() => read(60));
        expect(tableGets().length).toBe(1);
        vi.setSystemTime(Date.now() + 1_000);
        await asPlus(() => read(60));
        expect(tableGets().length, 'a 60 s read is held 30 s').toBe(2);
        expect(fetches.filter((u) => !u.endsWith('/meta')).length, 'never a Data API read more').toBe(1);
    });

    test('bounded in characters: an entry over a quarter of the cap is never held, the oldest go first, and the count is exact', async () => {
        const big = (n: number, tag: string) => retrieveRowsFrom(source, 'team_box', { big: String(n), tag }, 3600);
        const quarter = PAYLOAD_MEMO_MAX_CHARS / 4;
        await big(quarter + 10, 'huge');  // KV holds it
        await asPlus(() => big(quarter + 10, 'huge'));
        expect(payloadMemoStats().entries, 'too big to hold').toBe(0);
        const size = Math.floor(quarter * 0.9);
        for (const t of ['a', 'b', 'c', 'd', 'e']) { await big(size, t); await asPlus(() => big(size, t)); }
        const { entries, chars } = payloadMemoStats();
        expect(entries, 'five of 0.225x the cap do not fit; four do').toBe(4);
        expect(chars).toBeLessThanOrEqual(PAYLOAD_MEMO_MAX_CHARS);
        sdvGets.length = 0;
        await asPlus(() => big(size, 'a'));
        expect(tableGets().length, 'the oldest was dropped').toBe(1);
        sdvGets.length = 0;
        await asPlus(() => big(size, 'e'));
        expect(tableGets().length, 'the newest is held').toBe(0);
        clearPayloadMemo();
        expect(payloadMemoStats()).toEqual({ entries: 0, chars: 0 });
    });

    test('every caller gets its own rows: one render mutating them never reaches the next', async () => {
        await read();
        const a = await asPlus(() => read()) as any[];
        a[0].team_id = 99;
        a.push({ team_id: 3 });
        expect(await asPlus(() => read())).toEqual([{ team_id: 2 }]);
    });
});

describe('worker.ts sends only a Plus viewer\'s basketball page past the shared cache', () => {
    test('Plus: rendered uncached; lapsed, anonymous, flag off and a failed read: the cached Site copy', async () => {
        vi.resetModules();
        const handle = vi.fn(async () => new Response('rendered'));
        vi.doMock('@astrojs/cloudflare/handler', () => ({ handle }));
        // the mocked cloudflare:workers env keeps this file's SESSION (seeded in beforeEach); the flags are the fresh graph's
        const { FLAGS: F } = await import('../src/utils/features');
        const { default: worker } = await import('../src/worker');
        const site = vi.fn(async () => new Response('site'));
        const go = async (email?: string) => (await worker.fetch!(
            new Request('https://gameonpaper.com/nba/team/2', { headers: email ? { cookie: await cookie(email) } : {} }) as any,
            { PRO_COOKIE_SECRET: 'pro-secret' } as any, { exports: { Site: { fetch: site } } } as any)).text();
        const was = F['gop-plus'];
        try {
            F['gop-plus'] = 'preview';
            expect(await go('fan@example.com'), 'flag off').toBe('site');
            F['gop-plus'] = 'on';
            expect(await go('fan@example.com')).toBe('rendered');
            expect(await go('free@example.com')).toBe('site');
            expect(await go()).toBe('site');
            const kvGet = SESSION.get;
            SESSION.get = (async (k: string) => { if (k.startsWith('pro:ent:')) throw new Error('KV down'); return (kvGet as any)(k); }) as any;
            try { expect(await go('coach@example.edu'), 'KV down: the free page').toBe('site'); } finally { SESSION.get = kvGet; }
            expect(handle).toHaveBeenCalledTimes(1);
        } finally { F['gop-plus'] = was; }
    });
});
