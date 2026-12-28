/**
 * /account data export and deletion (lane G7). The export holds only the signed-in address's own rows and its stored
 * customer's invoices. Deletion runs from a link mailed to the address, spent in the browser signed in as it: live
 * subscriptions lose their address and are canceled at once, every row and counter goes, and pro:since refuses every
 * cookie the address had. Stripe keeps the customer and invoices.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv, SESSION as kv } from './helpers/memKV';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { proSessionEmail, sha256Hex } from '../src/resources/pro';
import { finishEmailChange, startDeletion } from '../src/resources/account';
import { GET as exportRoute } from '../src/pages/account/export';
import { POST as profile } from '../src/pages/account/profile';

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const T = Math.floor(Date.now() / 1000);
let calls: { method: string; path: string; body: string }[] = [];
let mails: any[] = [];
let stripeDown = false;
let failOnce: { method: string; path: string; status: number } | null = null;
let SUBS: Record<string, any> = {};
let CHECKOUTS: Record<string, string> = {};
let pagedRefused = false;   // invoices: one page with more, and the cursor refused
let draftsForever = false;   // invoices: every page drafts only, with more
let searchPaged = false;     // subscription search: a's results split over two pages
const INVOICES: Record<string, any[]> = {
    cus_a: [{ id: 'in_a1', number: 'A-1', created: T, total: 500, currency: 'usd', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/a1', invoice_pdf: null }],
    cus_b: [{ id: 'in_b1', number: 'B-SECRET', created: T, total: 900, currency: 'usd', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/b1', invoice_pdf: null }],
};
const sub = (id: string, email: string, status = 'active') => ({ id, status, metadata: { gop_email: email }, latest_invoice: { status: 'paid' },
    items: { data: [{ price: { lookup_key: 'gop_pro_monthly' }, current_period_end: T + 30 * 86_400 }] } });

beforeEach(async () => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    calls = []; mails = []; stripeDown = false; failOnce = null; CHECKOUTS = {}; pagedRefused = false; draftsForever = false; searchPaged = false;
    SUBS = { sub_p: sub('sub_p', 'a@example.com'), sub_l: sub('sub_l', 'a@example.com'), sub_x: sub('sub_x', 'a@example.com'),
        sub_c: sub('sub_c', 'a@example.com', 'canceled'), sub_b: sub('sub_b', 'b@example.com') };
    memEnv.RESEND_API_KEY = 're_test';
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const u = new URL(String(url));
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
        if (u.hostname === 'api.resend.com') { mails.push(JSON.parse(String(init?.body))); return json({ id: 'm1' }); }
        const method = init?.method ?? 'GET';
        if (method !== 'GET') calls.push({ method, path: u.pathname, body: String(init?.body ?? '') });
        if (stripeDown) return json({ error: { message: 'down' } }, 500);
        if (failOnce && failOnce.method === method && failOnce.path === u.pathname) { const s = failOnce.status; failOnce = null; return json({ error: { message: 'no' } }, s); }
        if (u.pathname === '/v1/invoices') {
            if (pagedRefused && u.searchParams.get('starting_after')) return json({ error: { message: 'No such invoice' } }, 400);
            if (draftsForever) return json({ data: [{ id: `in_d${Math.random().toString(36).slice(2)}`, status: 'draft' }], has_more: true });
            return json({ data: INVOICES[u.searchParams.get('customer') ?? ''] ?? [], has_more: pagedRefused });
        }
        if (u.pathname === '/v1/subscriptions/search') {
            const who = /'([^']+)'$/.exec(u.searchParams.get('query') ?? '')?.[1];
            const found = Object.values(SUBS).filter((s) => s.metadata?.gop_email === who);
            if (searchPaged && found.length > 1) {
                const second = u.searchParams.get('page') === 'p2';
                return json({ data: second ? found.slice(1) : found.slice(0, 1), has_more: !second, next_page: second ? null : 'p2' });
            }
            return json({ data: found });
        }
        const m = u.pathname.match(/^\/v1\/subscriptions\/(sub_\w+)$/);
        if (m) {
            const s = SUBS[m[1]];
            if (!s) return json({ error: { message: 'No such subscription' } }, 404);
            if (method === 'DELETE') s.status = 'canceled';
            // Stripe drops a metadata key set to ''
            if (method === 'POST') { const v = new URLSearchParams(String(init?.body ?? '')).get('metadata[gop_email]'); if (v === '') delete s.metadata.gop_email; else if (v !== null) s.metadata.gop_email = v; }
            return json(s);
        }
        const cs = u.pathname.match(/^\/v1\/checkout\/sessions\/(cs_\w+)(\/expire)?$/);
        if (cs) { if (cs[2]) CHECKOUTS[cs[1]] = 'expired'; return json({ id: cs[1], status: CHECKOUTS[cs[1]] }); }
        return json({ id: u.pathname.split('/').pop() });
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete memEnv.RESEND_API_KEY;
    for (const k of Object.keys(secrets)) delete secrets[k];
});

const cookie = async (email: string, mintedS?: number) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret', mintedS)}`;
/** Two subscribers, each with every kind of row. */
const seedTwo = async () => {
    // Use a fresh browser subscription fixture. No static credentials or push delivery.
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const p256dh = Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
    const auth = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');
    for (const [e, c, name] of [['a@example.com', 'cus_a', 'Ada'], ['b@example.com', 'cus_b', 'Bea Secret']]) {
        await kv.put(`pro:ent:${e}`, JSON.stringify({ tier: 'pro', expires: future(30), sub: e.startsWith('a') ? 'sub_p' : 'sub_b', ...(e.startsWith('a') ? { plusExpires: future(200), plusSub: 'sub_l' } : {}) }));
        await kv.put(`pro:cust:${e}`, c);
        await kv.put(`pro:acct:${e}`, JSON.stringify({ name, providers: { email: '2026-12-01' } }));
        await kv.put(`pro:board:${e}`, JSON.stringify([`${name}-board`]));
        await kv.put(`pro:board-mbb:${e}`, JSON.stringify([`${name}-hoops`]));
        await kv.put(`plus:teams:${e}:cfb`, JSON.stringify([`${name}-team`]));
        await kv.put(`plus:players:${e}:nba`, JSON.stringify([`${name}-star`]));
        await kv.put(`plus:alerts:${e}`, JSON.stringify({ follows: [{ league: 'nfl', kind: 'team', id: '21', name: 'Eagles', on: ['status'] }], devices: [{ endpoint: 'https://fcm.googleapis.com/fcm/send/x', p256dh, auth }] }));
        await kv.put(`pro:filters:${e}`, JSON.stringify({ q: `${name}-filter` }));
        const a = e.startsWith('a');
        await kv.put(`bill:subs:${e}`, JSON.stringify(a ? { sub_p: { label: 'Ada-view', at: 1 } } : { sub_b: { label: 'Bea-view', at: 1 } }));
        const h = await sha256Hex(e);
        const day = new Date().toISOString().slice(0, 10);
        await memEnv.PRO_BUCKET.put(`quota/dl/${h}.json`, JSON.stringify({ day, n: a ? 7 : 4, month: day.slice(0, 7), pdf: 0 }));
        await memEnv.PRO_BUCKET.put(`quota/plus/${h}.json`, JSON.stringify({ day: new Date().toISOString().slice(0, 10), n: a ? 2 : 5 }));
        await memEnv.PRO_BUCKET.put(`auth/chgn/${h}/${new Date().toISOString().slice(0, 10)}/0.json`, '{}');
    }
};
const exportAs = async (email: string | null, query = '') => exportRoute({
    request: new Request(`https://gameonpaper.com/account/export${query}`, { headers: email ? { cookie: await cookie(email) } : {} }),
    locals: { preview: true },
} as any) as Promise<Response>;
const confirm = async (t: string, cookieHeader: string | null) => {
    const { default: Page } = await import('../src/pages/account/delete.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return container.renderToResponse(Page, {
        request: new Request('https://gameonpaper.com/account/delete', {
            method: 'POST', body: new URLSearchParams({ t }),
            headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookieHeader ? { cookie: cookieHeader } : {}) },
        }),
        locals: { preview: true } as any,
    });
};
const view = async (t: string, cookieHeader: string | null) => {
    const { default: Page } = await import('../src/pages/account/delete.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return (await container.renderToResponse(Page, {
        request: new Request(`https://gameonpaper.com/account/delete?t=${t}`, { headers: cookieHeader ? { cookie: cookieHeader } : {} }),
        locals: { preview: true } as any,
    })).text();
};
const note = (r: Response) => new URL(r.headers.get('location')!, 'https://x').searchParams.get('profile');

describe('/account/export', () => {
    test("downloads the signed-in owner's data and only theirs; no parameter picks another address", async () => {
        await seedTwo();
        const r = await exportAs('a@example.com', '?email=b@example.com&customer=cus_b');
        expect(r.headers.get('content-disposition')).toContain('attachment');
        expect(r.headers.get('cache-control')).toBe('no-store');
        const text = await r.text();
        const d = JSON.parse(text);
        expect(d.email).toBe('a@example.com');
        expect(d.profile).toEqual({ name: 'Ada', providers: { email: '2026-12-01' } });
        expect(d.plan).toMatchObject({ tier: 'pro', sub: 'sub_p', plusSub: 'sub_l' });
        expect(d.saved.board).toEqual(['Ada-board']);
        expect(d.saved.board_mbb).toEqual(['Ada-hoops']);
        expect(d.saved.teams.cfb).toEqual(['Ada-team']);
        expect(d.saved.players).toEqual({ nba: ['Ada-star'], wnba: null, mbb: null, wbb: null });
        // the browsers as a count: a push address is that browser's secret
        expect(d.saved.alerts).toEqual({ follows: [{ league: 'nfl', kind: 'team', id: '21', name: 'Eagles', on: ['status'] }], browsers: 1 });
        expect(d.usage.downloads.today).toBe(7);
        expect(d.usage.csv_exports_today).toBe(2);
        expect(d.subscriptions).toEqual({ sub_p: { label: 'Ada-view', at: 1 } });
        expect(d.invoices.map((i: any) => i.number)).toEqual(['A-1']);
        expect(d.invoices_complete).toBe(true);
        for (const leak of ['Bea Secret', 'Bea-view', 'B-SECRET', 'cus_b', 'sub_b', 'b@example.com']) expect(text).not.toContain(leak);
    });

    test('signed out goes to sign-in; Stripe down still exports, marked incomplete', async () => {
        expect((await exportAs(null)).headers.get('location')).toBe('/pro/login');
        await seedTwo();
        stripeDown = true;
        const d = JSON.parse(await (await exportAs('a@example.com')).text());
        expect(d.invoices).toEqual([]);
        expect(d.invoices_complete).toBe(false);
        expect(d.profile.name).toBe('Ada');
    });

    test("an unreadable customer row is an incomplete invoice list, not an empty one", async () => {
        await seedTwo();
        const get = kv.get.bind(kv);
        vi.spyOn(kv, 'get').mockImplementation((k, type) => typeof k === 'string' && k.startsWith('pro:cust:') ? Promise.reject(new Error('KV down')) : get(k, type));
        const d = JSON.parse(await (await exportAs('a@example.com')).text());
        expect(d.invoices).toEqual([]);
        expect(d.invoices_complete).toBe(false);
    });

    test('any section unreadable marks the export incomplete; a refused cursor stops the list instead of repeating it', async () => {
        await seedTwo();
        const get = kv.get.bind(kv);
        const spy = vi.spyOn(kv, 'get').mockImplementation((k, type) => typeof k === 'string' && k.startsWith('pro:board:') ? Promise.reject(new Error('KV down')) : get(k, type));
        let d = JSON.parse(await (await exportAs('a@example.com')).text());
        expect(d.complete).toBe(false);
        expect(d.invoices_complete).toBe(true);
        spy.mockRestore();
        pagedRefused = true;
        d = JSON.parse(await (await exportAs('a@example.com')).text());
        expect(d.invoices.map((i: any) => i.number)).toEqual(['A-1']);
        expect(d.invoices_complete).toBe(false);
        expect(d.complete).toBe(false);
    });

    test('an unreadable usage counter is unknown and marks the export incomplete, not zero', async () => {
        await seedTwo();
        const h = await sha256Hex('a@example.com');
        await memEnv.PRO_BUCKET.put(`quota/dl/${h}.json`, '{not json');
        await memEnv.PRO_BUCKET.put(`quota/plus/${h}.json`, '{not json');
        const d = JSON.parse(await (await exportAs('a@example.com')).text());
        expect(d.usage).toEqual({ downloads: null, csv_exports_today: null });
        expect(d.complete).toBe(false);
    });

    test('a history of drafts stops at the page bound, marked incomplete', async () => {
        await seedTwo();
        draftsForever = true;
        const d = JSON.parse(await (await exportAs('a@example.com')).text());
        expect(d.invoices).toEqual([]);
        expect(d.invoices_complete).toBe(false);
        expect(vi.mocked(fetch).mock.calls.filter(([u]) => String(u).includes('/v1/invoices')).length).toBe(10);
    });

    test('a rate limiter that throws refuses the export', async () => {
        await seedTwo();
        (memEnv as any).PRO_LOGIN_RATE = { limit: async () => { throw new Error('limiter down'); } };
        try {
            expect((await exportAs('a@example.com')).status).toBe(429);
            expect(vi.mocked(fetch)).not.toHaveBeenCalled();
        } finally { delete (memEnv as any).PRO_LOGIN_RATE; }
    });

    test('past the rate limit: 429, and Stripe is not read', async () => {
        await seedTwo();
        (memEnv as any).PRO_LOGIN_RATE = { limit: async ({ key }: { key: string }) => ({ success: !key.startsWith('account-export:') }) };
        try {
            const r = await exportAs('a@example.com');
            expect(r.status).toBe(429);
            expect(vi.mocked(fetch)).not.toHaveBeenCalled();
        } finally { delete (memEnv as any).PRO_LOGIN_RATE; }
    });
});

describe('account deletion', () => {
    test('the request mails a link to the address itself, nothing else changes', async () => {
        await seedTwo();
        const r = await profile({
            request: new Request('https://gameonpaper.com/account/profile', {
                method: 'POST', body: new URLSearchParams({ action: 'delete' }),
                headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: await cookie('a@example.com') },
            }),
            locals: { preview: true },
        } as any);
        expect(note(r)).toBe('delete-sent');
        expect(mails).toHaveLength(1);
        expect(mails[0].to).toEqual(['a@example.com']);
        const t = String(mails[0].text).match(/\/account\/delete\?t=([0-9a-f]{64})/)![1];
        expect(await kv.get(`pro:del:${t}`, 'json')).toEqual({ email: 'a@example.com', at: expect.any(Number) });
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
    });

    test("the link cancels a's live subscriptions at once, removes every row, refuses every old cookie, and leaves b alone", async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        const old = await cookie('a@example.com', T - 60);
        const sameSecond = await cookie('a@example.com', Math.floor(Date.now() / 1000));
        const r = await confirm(t, old);
        expect(r.status).toBe(303);
        expect(r.headers.get('location')).toBe('/account/delete?deleted=1');
        expect(r.headers.get('set-cookie')).toMatch(/^gop_pro=;/);
        // each live one, the search's second purchase included: its address cleared, then canceled; never the ended
        // one, never b's, never the customer (Stripe keeps it and its invoices)
        for (const id of ['sub_p', 'sub_l', 'sub_x']) {
            const mine = calls.filter((c) => c.path === `/v1/subscriptions/${id}`);
            expect(mine.map((c) => c.method), id).toEqual(['POST', 'DELETE']);
            expect(mine[0].body).toBe('metadata%5Bgop_email%5D=');
        }
        expect(calls.some((c) => /sub_c|sub_b|customers/.test(c.path))).toBe(false);
        // the address's sign-in log rows are erased (resources/signinLog.ts forgetSignIns)
        expect(calls.filter((c) => c.path === '/gop/forget').map((c) => JSON.parse(c.body))).toMatchObject([{ who: 'a@example.com', to: null }]);
        for (const k of ['pro:ent', 'pro:cust', 'pro:board', 'pro:board-mbb', 'pro:acct', 'pro:filters', 'bill:subs']) expect(await kv.get(`${k}:a@example.com`), k).toBeNull();
        expect(await kv.get('plus:teams:a@example.com:cfb')).toBeNull();
        expect(await kv.get('plus:players:a@example.com:nba')).toBeNull();
        expect(await kv.get('plus:alerts:a@example.com')).toBeNull();
        const ha = await sha256Hex('a@example.com');
        for (const k of [`quota/dl/${ha}.json`, `quota/plus/${ha}.json`, `auth/chgn/${ha}/${new Date().toISOString().slice(0, 10)}/0.json`]) expect(memEnv.PRO_BUCKET.m.has(k), k).toBe(false);
        // every cookie refused, for the cookie's 30 days
        expect(Number(await kv.get('pro:since:a@example.com'))).toBeGreaterThanOrEqual(T);
        expect(kv.m.get('pro:since:a@example.com')!.exp! - Date.now()).toBeGreaterThan(29 * 86_400_000);
        expect(await proSessionEmail(old, 'pro-secret')).toBeNull();
        expect(await proSessionEmail(sameSecond, 'pro-secret')).toBeNull();
        expect(await kv.get(`pro:del:${t}`)).toBeNull();
        expect(mails.map((m) => m.to[0])).toEqual(['a@example.com']);
        // b untouched
        expect(await kv.get('pro:acct:b@example.com', 'json')).toMatchObject({ name: 'Bea Secret' });
        expect(await kv.get('pro:ent:b@example.com')).not.toBeNull();
        const hb = await sha256Hex('b@example.com');
        for (const k of [`quota/dl/${hb}.json`, `quota/plus/${hb}.json`]) expect(memEnv.PRO_BUCKET.m.has(k), k).toBe(true);
        for (const k of ['pro:filters', 'bill:subs', 'pro:cust']) expect(await kv.get(`${k}:b@example.com`), k).not.toBeNull();
        expect(await kv.get('pro:since:b@example.com')).toBeNull();
        expect(SUBS.sub_b.status).toBe('active');
    });

    test('the link opened signed in as anyone else, or signed out, or expired, deletes nothing', async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        for (const c of [await cookie('b@example.com'), null]) expect(note(await confirm(t, c))).toBe('delete-elsewhere');
        expect(note(await confirm('ab'.repeat(32), await cookie('a@example.com')))).toBe('delete-expired');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
    });

    test("a subscription the stale row names but that belongs to another address now is left alone", async () => {
        await seedTwo();
        SUBS.sub_l.metadata.gop_email = 'z@example.com';   // an email change moved it; a's row still names it
        const t = await startDeletion('a@example.com');
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(calls.some((c) => c.path === '/v1/subscriptions/sub_l')).toBe(false);
        expect(SUBS.sub_l.status).toBe('active');
    });

    test.each([
        { id: 'sub_b' }, { status: null }, { status: ' ' }, { status: 'unknown' },
        { metadata: [] }, { metadata: 'bad' }, { metadata: { gop_email: 42 } },
        { metadata: { gop_email: null } }, { metadata: { gop_email: 'invalid' } },
    ])('a malformed subscription lookup (%j) stops deletion before any subscription write', async invalid => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        Object.assign(SUBS.sub_l, invalid);
        calls = [];
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        expect(calls.some(c => c.path.startsWith('/v1/subscriptions/') && c.method !== 'GET')).toBe(false);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
    });

    test.each([null, undefined, {}])('absent metadata (%j) is not proof of ownership on a first deletion', async metadata => {
        await seedTwo();
        SUBS.sub_l.metadata = metadata;
        const t = await startDeletion('a@example.com');
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(SUBS.sub_l.status).toBe('active');
    });

    test('ambiguous ownership stops an email change before any subscription or customer write', async () => {
        await seedTwo();
        const token = 'd'.repeat(64);
        await kv.put(`pro:chg:${token}`, JSON.stringify({ from: 'a@example.com', to: 'n@example.com' }));
        SUBS.sub_l.metadata.gop_email = 42;
        expect((await finishEmailChange(token, 'a@example.com')).result).toBe('failed');
        expect(calls.some(c => c.method !== 'GET')).toBe(false);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
        expect(await kv.get('pro:ent:n@example.com')).toBeNull();
    });

    test('a recorded deletion retry distinguishes malformed ownership from absent metadata', async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        failOnce = { method: 'DELETE', path: '/v1/subscriptions/sub_x', status: 500 };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        calls = [];
        SUBS.sub_x.metadata = { gop_email: 42 };
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        expect(calls.some(c => c.method !== 'GET')).toBe(false);
        expect(SUBS.sub_x.status).toBe('active');
        delete SUBS.sub_x.metadata;
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(SUBS.sub_x.status).toBe('canceled');
    });

    test('a failure part-way is finished by the same link; a refused key is logged as an error', async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        failOnce = { method: 'DELETE', path: '/v1/subscriptions/sub_l', status: 500 };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(SUBS.sub_l.status).toBe('canceled');
        expect(await kv.get('pro:ent:a@example.com')).toBeNull();

        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_b' }));
        const tb = await startDeletion('b@example.com');
        failOnce = { method: 'POST', path: '/v1/subscriptions/sub_b', status: 403 };
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(note(await confirm(tb, await cookie('b@example.com')))).toBe('delete-retry');
        expect(err.mock.calls.flat().join(' ')).toContain('403');
    });

    test('the link page (GET) deletes nothing; signed in as another address, it says so before any button', async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        expect(await view(t, await cookie('a@example.com'))).toContain('account-delete-confirm');
        const other = await view(t, await cookie('b@example.com'));
        expect(other).toContain('account-delete-elsewhere');
        expect(other).not.toContain('account-delete-confirm');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
        expect(await kv.get(`pro:del:${t}`)).not.toBeNull();
    });

    test("a retry still cancels the subscription the first try already took the address off", async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        failOnce = { method: 'DELETE', path: '/v1/subscriptions/sub_x', status: 500 };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        expect(SUBS.sub_x.metadata.gop_email).toBeUndefined();   // search finds it under a no more
        expect((await kv.get(`pro:del:${t}`, 'json') as any).subs).toEqual(expect.arrayContaining(['sub_p', 'sub_l', 'sub_x']));
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(SUBS.sub_x.status).toBe('canceled');
    });

    test("a retry that reads the token stale (another colo) still cancels the cleared subscription, from R2", async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        failOnce = { method: 'DELETE', path: '/v1/subscriptions/sub_x', status: 500 };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        await kv.put(`pro:del:${t}`, JSON.stringify({ email: 'a@example.com' }));   // the write not seen here yet
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(SUBS.sub_x.status).toBe('canceled');
        expect([...memEnv.PRO_BUCKET.m.keys()].filter((k) => k.startsWith('del/'))).toEqual([]);
    });

    test('a deletion part-way through holds the address: no email change can start until it is done', async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        failOnce = { method: 'DELETE', path: '/v1/subscriptions/sub_l', status: 500 };
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        const chg = 'd'.repeat(64);
        await kv.put(`pro:chg:${chg}`, JSON.stringify({ from: 'a@example.com', to: 'n@example.com' }));
        expect((await finishEmailChange(chg, 'a@example.com')).result).toBe('busy');
        expect(SUBS.sub_p.metadata.gop_email).toBeUndefined();
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(memEnv.PRO_BUCKET.m.has(`chg/lock/${await sha256Hex('a@example.com')}.json`)).toBe(false);
    });

    test("the spent link is removed even when KV refuses the first delete (one write a second)", async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        const del = kv.delete.bind(kv);
        let refused = 0;
        vi.spyOn(kv, 'delete').mockImplementation(async (k: string) => { if (k === `pro:del:${t}` && !refused++) throw new Error('429'); return del(k); });
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(refused).toBe(2);
        expect(await kv.get(`pro:del:${t}`)).toBeNull();
    });

    test('a plan row naming a subscription Stripe no longer has does not block the deletion', async () => {
        await seedTwo();
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_gone', plusExpires: future(200), plusSub: 'sub_l' }));
        const t = await startDeletion('a@example.com');
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(SUBS.sub_l.status).toBe('canceled');
        expect(calls.some((c) => c.path.includes('sub_gone'))).toBe(false);
    });

    test('an open Checkout tab is expired before anything is canceled; a paid one not yet landed waits', async () => {
        await seedTwo();
        await kv.put('bill:open:a@example.com', JSON.stringify(['cs_open']));
        CHECKOUTS.cs_open = 'open';
        const t = await startDeletion('a@example.com');
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(calls[0].path).toBe('/v1/checkout/sessions/cs_open/expire');
        expect(await kv.get('bill:open:a@example.com')).toBeNull();

        await kv.put('bill:open:b@example.com', JSON.stringify(['cs_paid']));
        CHECKOUTS.cs_paid = 'complete';
        calls = [];
        const tb = await startDeletion('b@example.com');
        expect(note(await confirm(tb, await cookie('b@example.com')))).toBe('delete-retry');
        expect(calls).toEqual([]);
        expect(SUBS.sub_b.status).toBe('active');
        expect(await kv.get('pro:ent:b@example.com')).not.toBeNull();
    });

    test('an email change part-way through holds the address; once its token is gone the lock is no bar and is removed', async () => {
        await seedTwo();
        const held = 'c'.repeat(64);
        const lock = `chg/lock/${await sha256Hex('a@example.com')}.json`;
        await memEnv.PRO_BUCKET.put(lock, held);
        await kv.put(`pro:chg:${held}`, JSON.stringify({ from: 'a@example.com', to: 'n@example.com', started: true }));
        const t = await startDeletion('a@example.com');
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-busy');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
        await kv.delete(`pro:chg:${held}`);
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(memEnv.PRO_BUCKET.m.has(lock)).toBe(false);
    });

    test("once deleted, every link mailed before is spent: the address's next account survives them", async () => {
        await seedTwo();
        const t1 = await startDeletion('a@example.com');
        const t2 = await startDeletion('a@example.com');
        // the spent link's own delete refused twice: it stays in KV, and is spent all the same
        const del = kv.delete.bind(kv);
        vi.spyOn(kv, 'delete').mockImplementation(async (k: string) => { if (k === `pro:del:${t1}`) throw new Error('429'); return del(k); });
        expect((await confirm(t1, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(await kv.get(`pro:del:${t1}`)).not.toBeNull();
        // the link stays spent past the day's marker: its own record says so
        const done = `auth/deldone/${await sha256Hex('a@example.com')}.json`;
        const marker = memEnv.PRO_BUCKET.m.get(done);
        memEnv.PRO_BUCKET.m.delete(done);
        expect(note(await confirm(t1, await cookie('a@example.com', Math.floor(Date.now() / 1000) + 2)))).toBe('delete-expired');
        memEnv.PRO_BUCKET.m.set(done, marker!);
        // a new account under the address, signed in afresh
        await new Promise((r) => setTimeout(r, 1_100));
        await kv.put('pro:acct:a@example.com', JSON.stringify({ name: 'New Ada' }));
        const fresh = await cookie('a@example.com', Math.floor(Date.now() / 1000));
        for (const t of [t1, t2]) expect(note(await confirm(t, fresh)), t).toBe('delete-expired');
        expect(await kv.get('pro:acct:a@example.com', 'json')).toEqual({ name: 'New Ada' });
        // a link it asks for now still works
        await new Promise((r) => setTimeout(r, 5));
        const t3 = await startDeletion('a@example.com');
        expect((await confirm(t3, fresh)).headers.get('location')).toBe('/account/delete?deleted=1');
        expect(await kv.get('pro:acct:a@example.com')).toBeNull();
    });

    test('an R2 read that fails before anything starts answers retry, not an error', async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        vi.spyOn(memEnv.PRO_BUCKET, 'get').mockRejectedValueOnce(new Error('R2 down'));
        expect(note(await confirm(t, await cookie('a@example.com')))).toBe('delete-retry');
        expect(calls).toEqual([]);
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
    });

    test('a first try that fails with nothing to cancel still keeps the link 7 days for the retry', async () => {
        await seedTwo();
        await kv.put('bill:open:b@example.com', JSON.stringify(['cs_paid']));
        CHECKOUTS.cs_paid = 'complete';
        delete SUBS.sub_b;
        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'pro', expires: future(30) }));
        const tb = await startDeletion('b@example.com');
        expect(note(await confirm(tb, await cookie('b@example.com')))).toBe('delete-retry');
        expect(kv.m.get(`pro:del:${tb}`)!.exp! - Date.now()).toBeGreaterThan(6 * 86_400_000);
    });

    test('a subscription on the search\'s second page is canceled too', async () => {
        await seedTwo();
        searchPaged = true;
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30) }));   // the row names none
        const t = await startDeletion('a@example.com');
        expect((await confirm(t, await cookie('a@example.com'))).headers.get('location')).toBe('/account/delete?deleted=1');
        for (const id of ['sub_p', 'sub_l', 'sub_x']) expect(SUBS[id].status, id).toBe('canceled');
    });
});
