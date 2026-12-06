/**
 * /account data export and deletion (lane G7). The export holds only the signed-in address's own rows and its stored
 * customer's invoices. Deletion runs from a link mailed to the address, spent in the browser signed in as it: live
 * subscriptions lose their address and are canceled at once, every row and counter goes, and a 30-day tombstone
 * refuses every cookie the address had. Stripe keeps the customer and invoices.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv } from './helpers/memKV';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { proSessionEmail, sha256Hex } from '../src/resources/pro';
import { startDeletion } from '../src/resources/account';
import { GET as exportRoute } from '../src/pages/account/export';
import { POST as profile } from '../src/pages/account/profile';

const kv = memEnv.SESSION;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const T = Math.floor(Date.now() / 1000);
let calls: { method: string; path: string; body: string }[] = [];
let mails: any[] = [];
let stripeDown = false;
let failOnce: { method: string; path: string; status: number } | null = null;
let SUBS: Record<string, any> = {};
const INVOICES: Record<string, any[]> = {
    cus_a: [{ id: 'in_a1', number: 'A-1', created: T, total: 500, currency: 'usd', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/a1', invoice_pdf: null }],
    cus_b: [{ id: 'in_b1', number: 'B-SECRET', created: T, total: 900, currency: 'usd', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/b1', invoice_pdf: null }],
};
const sub = (id: string, email: string, status = 'active') => ({ id, status, metadata: { gop_email: email }, latest_invoice: { status: 'paid' },
    items: { data: [{ price: { lookup_key: 'gop_pro_monthly' }, current_period_end: T + 30 * 86_400 }] } });

beforeEach(async () => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    calls = []; mails = []; stripeDown = false; failOnce = null;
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
        if (u.pathname === '/v1/invoices') return json({ data: INVOICES[u.searchParams.get('customer') ?? ''] ?? [], has_more: false });
        if (u.pathname === '/v1/subscriptions/search') {
            const who = /'([^']+)'$/.exec(u.searchParams.get('query') ?? '')?.[1];
            return json({ data: Object.values(SUBS).filter((s) => s.metadata.gop_email === who) });
        }
        const m = u.pathname.match(/^\/v1\/subscriptions\/(sub_\w+)$/);
        if (m && SUBS[m[1]]) {
            const s = SUBS[m[1]];
            if (method === 'DELETE') s.status = 'canceled';
            if (method === 'POST') { const v = new URLSearchParams(String(init?.body ?? '')).get('metadata[gop_email]'); if (v !== null) s.metadata.gop_email = v; }
            return json(s);
        }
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
    for (const [e, c, name] of [['a@example.com', 'cus_a', 'Ada'], ['b@example.com', 'cus_b', 'Bea Secret']]) {
        await kv.put(`pro:ent:${e}`, JSON.stringify({ tier: 'pro', expires: future(30), sub: e.startsWith('a') ? 'sub_p' : 'sub_b', ...(e.startsWith('a') ? { plusExpires: future(200), plusSub: 'sub_l' } : {}) }));
        await kv.put(`pro:cust:${e}`, c);
        await kv.put(`pro:acct:${e}`, JSON.stringify({ name, providers: { email: '2026-12-01' } }));
        await kv.put(`pro:board:${e}`, JSON.stringify([`${name}-board`]));
        await kv.put(`plus:teams:${e}:cfb`, JSON.stringify([`${name}-team`]));
        await memEnv.PRO_BUCKET.put(`quota/dl/${await sha256Hex(e)}.json`, JSON.stringify({ day: new Date().toISOString().slice(0, 10), n: 7 }));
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
        expect(d.saved.teams.cfb).toEqual(['Ada-team']);
        expect(d.usage.downloads.today).toBe(7);
        expect(d.invoices.map((i: any) => i.number)).toEqual(['A-1']);
        expect(d.invoices_complete).toBe(true);
        for (const leak of ['Bea Secret', 'B-SECRET', 'cus_b', 'sub_b', 'b@example.com']) expect(text).not.toContain(leak);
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
        expect(await kv.get(`pro:del:${t}`, 'json')).toEqual({ email: 'a@example.com' });
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:a@example.com')).not.toBeNull();
    });

    test("the link cancels a's live subscriptions at once, removes every row, refuses every old cookie, and leaves b alone", async () => {
        await seedTwo();
        const t = await startDeletion('a@example.com');
        const old = await cookie('a@example.com', T - 60);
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
        for (const k of ['pro:ent', 'pro:cust', 'pro:board']) expect(await kv.get(`${k}:a@example.com`), k).toBeNull();
        expect(await kv.get('plus:teams:a@example.com:cfb')).toBeNull();
        expect(memEnv.PRO_BUCKET.m.has(`quota/dl/${await sha256Hex('a@example.com')}.json`)).toBe(false);
        // the tombstone: only `since`, for the cookie's 30 days
        expect(Object.keys(await kv.get('pro:acct:a@example.com', 'json'))).toEqual(['since']);
        expect(kv.m.get('pro:acct:a@example.com')!.exp! - Date.now()).toBeGreaterThan(29 * 86_400_000);
        expect(await proSessionEmail(old, 'pro-secret')).toBeNull();
        expect(await kv.get(`pro:del:${t}`)).toBeNull();
        expect(mails.map((m) => m.to[0])).toEqual(['a@example.com']);
        // b untouched
        expect(await kv.get('pro:acct:b@example.com', 'json')).toMatchObject({ name: 'Bea Secret' });
        expect(await kv.get('pro:ent:b@example.com')).not.toBeNull();
        expect(memEnv.PRO_BUCKET.m.has(`quota/dl/${await sha256Hex('b@example.com')}.json`)).toBe(true);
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
});
