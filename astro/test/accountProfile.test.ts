/**
 * /account profile (lane G7): display name, an email change proved by a link to the new address while signed in
 * as the old one, and the sign-in methods seen. The old address stays until the link is spent.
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
import { mintProCookie, PRO_COOKIE, verifyProCookie } from '../src/utils/pro';
import { cleanName, mergeEntitlementRows, parseAccount } from '../src/utils/account';
import { claimChangeSend, readAccount, recordSignIn, startEmailChange } from '../src/resources/account';
import { updateEntitlement, deleteEntitlement, claimLoginSend, proSessionEmail, sha256Hex } from '../src/resources/pro';
import { POST as profile } from '../src/pages/account/profile';
import { updateHold, withEntitlementWrites } from '../src/resources/entitlementWrites';
import { keyedRequest } from '../src/utils/cacheKey';

const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
let calls: { path: string; body: string }[] = [];
let mails: any[] = [];
let stripeDown = false;
/** Stripe's subscriptions, by id; a write to metadata lands here, as it would in Stripe. */
let SUBS: Record<string, any> = {};
/** The path of a write to fail once, and with what status. */
let failOnce: { path: string; status: number } | null = null;
/** Search lag: the address Stripe's search still lists a subscription under, by id. */
let lagged: Record<string, string> = {};
/** Checkout sessions' statuses, by id. */
let CHECKOUT: Record<string, string> = {};
const END = Math.floor(Date.now() / 1000) + 60 * 86_400;
const sub = (id: string, key: string, email: string, status = 'active') => ({
    id, status, metadata: { gop_email: email }, latest_invoice: { status: 'paid' },
    items: { data: [{ price: { lookup_key: key }, current_period_end: END }] },
});

beforeEach(() => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    calls = [];
    mails = [];
    stripeDown = false;
    failOnce = null;
    lagged = {};
    CHECKOUT = {};
    SUBS = {
        sub_p: sub('sub_p', 'gop_pro_monthly', 'old@example.com'),
        sub_l: sub('sub_l', 'gop_plus_annual', 'old@example.com'),
        // a second purchase the row doesn't name, and an ended one: found by Stripe's search
        sub_x: { ...sub('sub_x', 'gop_analyst_monthly', 'old@example.com'), customer: 'cus_x' },
        sub_c: sub('sub_c', 'gop_pro_monthly', 'old@example.com', 'canceled'),
    };
    memEnv.RESEND_API_KEY = 're_test';
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const u = new URL(String(url));
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
        if (u.hostname === 'api.resend.com') { mails.push(JSON.parse(String(init?.body))); return json({ id: 'm1' }); }
        const write = (init?.method ?? 'GET') !== 'GET';
        if (write) calls.push({ path: u.pathname, body: String(init?.body ?? '') });
        if (stripeDown) return json({ error: { message: 'down' } }, 500);
        if (write && failOnce?.path === u.pathname) { const s = failOnce.status; failOnce = null; return json({ error: { message: 'no' } }, s); }
        if (u.pathname === '/v1/subscriptions/search') {
            const who = /'([^']+)'$/.exec(u.searchParams.get('query') ?? '')?.[1];
            return json({ data: Object.values(SUBS).filter((s) => (lagged[s.id] ?? s.metadata.gop_email) === who) });
        }
        const cs = u.pathname.match(/^\/v1\/checkout\/sessions\/(cs_\w+)(\/expire)?$/);
        if (cs) { if (cs[2]) CHECKOUT[cs[1]] = 'expired'; return json({ id: cs[1], status: CHECKOUT[cs[1]] ?? 'expired' }); }
        const m = u.pathname.match(/^\/v1\/subscriptions\/(sub_\w+)$/);
        if (m) {
            const s = SUBS[m[1]];
            if (!s) return json({ error: { message: 'No such subscription' } }, 404);
            const to = new URLSearchParams(String(init?.body ?? '')).get('metadata[gop_email]');
            if (write && to) s.metadata.gop_email = to;
            return json(s);
        }
        return json({ id: u.pathname.split('/').pop() });
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    delete memEnv.RESEND_API_KEY;
    for (const k of Object.keys(secrets)) delete secrets[k];
});

const cookie = async (email: string, mintedS?: number) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret', mintedS)}`;
const post = async (fields: Record<string, string>, email: string | null, locals: any = { preview: true }) => profile({
    request: new Request('https://gameonpaper.com/account/profile', {
        method: 'POST', body: new URLSearchParams(fields),
        headers: { 'content-type': 'application/x-www-form-urlencoded', ...(email ? { cookie: await cookie(email) } : {}) },
    }),
    locals,
} as any) as Promise<Response>;
const confirm = async (t: string, email: string | null) => {
    const { default: Page } = await import('../src/pages/account/email.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return container.renderToResponse(Page, {
        request: new Request('https://gameonpaper.com/account/email', {
            method: 'POST', body: new URLSearchParams({ t }),
            headers: { 'content-type': 'application/x-www-form-urlencoded', ...(email ? { cookie: await cookie(email) } : {}) },
        }),
        locals: { preview: true } as any,
    });
};
const renderAccount = async (email: string, query = '') => {
    const { default: Page } = await import('../src/pages/account.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return (await container.renderToResponse(Page, {
        request: new Request(`https://gameonpaper.com/account${query}`, { headers: { cookie: await cookie(email) } }),
        locals: { preview: true } as any,
    })).text();
};
const note = (r: Response) => new URL(r.headers.get('location')!, 'https://x').searchParams.get('profile');

/** An address with a plan on a subscription, a Stripe customer, and its other rows. */
const seedOld = async () => {
    await kv.put('pro:ent:old@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p', plusExpires: future(200), plusSub: 'sub_l' }));
    await kv.put('pro:cust:old@example.com', 'cus_old');
    await kv.put('bill:subs:old@example.com', JSON.stringify({}));
    await kv.put('pro:acct:old@example.com', JSON.stringify({ name: 'Ada' }));
    await kv.put('pro:board:old@example.com', '["x"]');
    await kv.put('pro:board-mbb:old@example.com', '["y"]');
    await kv.put('plus:teams:old@example.com:cfb', '["333"]');
        await kv.put('plus:players:old@example.com:nba', '["2544"]');
        await kv.put('plus:alerts:old@example.com', '{"follows":[]}');
    await memEnv.PRO_BUCKET.put(`quota/dl/${await sha256Hex('old@example.com')}.json`, '{"day":"2026-12-06","n":40}');
};

describe('/account profile: name', () => {
    test('saves a cleaned name, and an empty one clears it', async () => {
        let r = await post({ action: 'name', name: '  Ada\u0000 ​ Lovelace ' }, 'a@example.com');
        expect(r.status).toBe(303);
        expect(note(r)).toBe('name-saved');
        expect(await readAccount('a@example.com')).toEqual({ name: 'Ada Lovelace' });
        expect(await renderAccount('a@example.com', '?profile=name-saved')).toContain('value="Ada Lovelace"');
        r = await post({ action: 'name', name: '' }, 'a@example.com');
        expect(await readAccount('a@example.com')).toEqual({});
    });

    test('signed out goes to sign-in; flags off is a 404; an unknown action changes nothing', async () => {
        expect((await post({ action: 'name', name: 'x' }, null)).headers.get('location')).toBe('/pro/login');
        expect((await post({ action: 'name', name: 'x' }, 'a@example.com', {})).status).toBe(404);
        expect(note(await post({ action: 'nope' }, 'a@example.com'))).toBe('invalid');
        expect(kv.m.size).toBe(0);
    });

    test('names and providers are parsed defensively', () => {
        expect(cleanName('x'.repeat(200))).toHaveLength(80);
        // an invisible character inside a name is dropped, not turned into a space; the joiners emoji need stay
        expect(cleanName('Jo\u200Bhn')).toBe('John');
        expect(cleanName('\u{1F469}\u200D\u{1F4BB}')).toBe('\u{1F469}\u200D\u{1F4BB}');
        expect(parseAccount({ name: 3, providers: { email: '2026-12-01', google: 'yesterday', x: '2026-01-01' } })).toEqual({ name: '3', providers: { email: '2026-12-01' } });
        expect(parseAccount('junk')).toEqual({});
    });
});

describe('/account profile: sign-in methods', () => {
    test('each sign-in records its method and day, kept beside the name', async () => {
        await post({ action: 'name', name: 'Ada' }, 'a@example.com');
        await recordSignIn('a@example.com', 'email', new Date('2026-12-01T10:00:00Z'));
        await recordSignIn('a@example.com', 'google', new Date('2026-12-05T10:00:00Z'));
        expect(await readAccount('a@example.com')).toEqual({ name: 'Ada', providers: { email: '2026-12-01', google: '2026-12-05' } });
        expect(await renderAccount('a@example.com')).toMatch(/Email link \(last used 2026-12-01\).*Google \(last used 2026-12-05\)/s);
    });
});

describe('/account profile: email change', () => {
    test('a request mails a 15-minute link to the new address only; the account stays put', async () => {
        await seedOld();
        const r = await post({ action: 'email', email: ' New@Example.com ' }, 'old@example.com');
        expect(note(r)).toBe('email-sent');
        expect(mails).toHaveLength(1);
        expect(mails[0].to).toEqual(['new@example.com']);
        const t = String(mails[0].text).match(/\/account\/email\?t=([0-9a-f]{64})/)![1];
        expect(await kv.get(`pro:chg:${t}`, 'json')).toEqual({ from: 'old@example.com', to: 'new@example.com' });
        expect(kv.m.get(`pro:chg:${t}`)!.exp).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
        expect(calls).toEqual([]);
    });

    test("an invalid or same address is refused; past 3 a day the account waits; the new address's sign-in mail isn't held back", async () => {
        expect(note(await post({ action: 'email', email: 'not-an-email' }, 'old@example.com'))).toBe('email-invalid');
        expect(note(await post({ action: 'email', email: 'OLD@example.com' }, 'old@example.com'))).toBe('email-invalid');
        for (const to of ['n1@example.com', 'n2@example.com', 'n3@example.com']) {
            expect(note(await post({ action: 'email', email: to }, 'old@example.com'))).toBe('email-sent');
        }
        expect(note(await post({ action: 'email', email: 'n4@example.com' }, 'old@example.com'))).toBe('email-wait');
        expect(mails).toHaveLength(3);
        expect(await claimLoginSend('n1@example.com')).toBe(true);
    });

    test('the link moves every row, Stripe first, and signs this browser in as the new address', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const put = vi.spyOn(kv, 'put');
        const r = await confirm(t, 'old@example.com');
        // KV takes one write per key per second: the subscription views are written once, not copied then rewritten
        expect(put.mock.calls.filter(([k]) => k === 'bill:subs:new@example.com')).toHaveLength(1);
        put.mockRestore();
        expect(r.status).toBe(303);
        expect(note(r)).toBe('email-done');
        // each live subscription's metadata (what the webhook keys on), the search's second purchase too but not
        // the ended one; and the customer's email (receipts)
        expect(calls.map((c) => c.path).sort()).toEqual(['/gop/forget', '/v1/customers/cus_old', '/v1/customers/cus_x', '/v1/subscriptions/sub_l', '/v1/subscriptions/sub_p', '/v1/subscriptions/sub_x']);
        // the sign-in log's rows move with the account (resources/signinLog.ts forgetSignIns)
        expect(JSON.parse(calls.find((c) => c.path === '/gop/forget')!.body)).toMatchObject({ who: 'old@example.com', to: 'new@example.com' });
        expect(calls.find((c) => c.path === '/v1/subscriptions/sub_p')!.body).toContain('metadata%5Bgop_email%5D=new%40example.com');
        expect(calls.find((c) => c.path === '/v1/customers/cus_old')!.body).toContain('email=new%40example.com');
        for (const k of ['pro:ent', 'pro:cust', 'bill:subs', 'pro:acct', 'pro:board', 'pro:board-mbb']) {
            expect(await kv.get(`${k}:new@example.com`)).not.toBeNull();
            expect(await kv.get(`${k}:old@example.com`)).toBeNull();
        }
        expect(await kv.get('plus:teams:new@example.com:cfb')).toBe('["333"]');
        expect(await kv.get('plus:players:new@example.com:nba')).toBe('["2544"]');
        expect(await kv.get('plus:alerts:new@example.com')).toBe('{"follows":[]}');
        // the plan: Stripe's fresh period, not the old row's stale date
        const ent = await kv.get('pro:ent:new@example.com', 'json');
        expect(ent.tier).toBe('pro');
        expect(Date.parse(ent.expires)).toBeGreaterThan(Date.now() + 59 * 86_400_000);
        expect(ent.plusSub).toBe('sub_l');
        // the download counter moved: a new address is no new quota
        expect(memEnv.PRO_BUCKET.m.get(`quota/dl/${await sha256Hex('new@example.com')}.json`)!.v).toBe('{"day":"2026-12-06","n":40}');
        expect(memEnv.PRO_BUCKET.m.has(`quota/dl/${await sha256Hex('old@example.com')}.json`)).toBe(false);
        // the old address is told
        expect(mails.map((m) => m.to[0])).toEqual(['old@example.com']);
        // another link from the old address, spent afterwards while Stripe's search still lists the subscriptions
        // under it, has nothing left to move: they name the new address now
        lagged = { sub_p: 'old@example.com', sub_l: 'old@example.com', sub_x: 'old@example.com' };
        calls = [];
        const t2 = await startEmailChange('old@example.com', 'other@example.com');
        expect(note(await confirm(t2, 'old@example.com'))).toBe('email-expired');
        expect(calls).toEqual([]);
        expect(SUBS.sub_p.metadata.gop_email).toBe('new@example.com');
        expect(await kv.get('plus:teams:old@example.com:cfb')).toBeNull();
        expect(await kv.get(`pro:chg:${t}`)).toBeNull();
        // every cookie of the old address is refused from now on
        expect(await proSessionEmail(await cookie('old@example.com', Math.floor(Date.now() / 1000) - 5), 'pro-secret')).toBeNull();
        const set = r.headers.get('set-cookie')!;
        expect(await verifyProCookie(decodeURIComponent(set.split(';')[0].split('=').slice(1).join('=')), 'pro-secret')).toBe('new@example.com');
    });

    test('the link opened signed in as anyone else, or signed out, changes nothing', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        for (const who of ['new@example.com', 'mallory@example.com', null]) {
            const r = await confirm(t, who);
            expect(note(r)).toBe('email-elsewhere');
            expect(r.headers.get('set-cookie')).toBeNull();
        }
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
        expect(await kv.get(`pro:chg:${t}`)).not.toBeNull();
        expect(SUBS.sub_p.metadata.gop_email).toBe('old@example.com');
    });

    test('a spent, expired or forged token changes nothing', async () => {
        await seedOld();
        expect(note(await confirm('ab'.repeat(32), 'old@example.com'))).toBe('email-expired');
        expect(note(await confirm('../pro:ent:old@example.com', 'old@example.com'))).toBe('email-expired');
        const t = await startEmailChange('old@example.com', 'new@example.com');
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(Date.now() + 16 * 60_000);
        try { expect(note(await confirm(t, 'old@example.com'))).toBe('email-expired'); } finally { vi.useRealTimers(); }
        expect(calls).toEqual([]);
    });

    test('a new address that already has a plan or a Stripe customer is refused', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        await kv.put('pro:ent:new@example.com', JSON.stringify({ tier: 'plus', expires: future(5) }));
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-taken');
        await deleteEntitlement('new@example.com');
        await kv.put('pro:cust:new@example.com', 'cus_new');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-taken');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:cust:new@example.com')).toBe('cus_new');
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
    });

    test('a failure part-way is finished by the same link, even after a webhook wrote part of the new row', async () => {
        await seedOld();
        await kv.put('pro:ent:old@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p', team: '333', addons: ['portal'], plusExpires: future(200), plusSub: 'sub_l' }));
        const t = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/subscriptions/sub_l', status: 500 };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        warn.mockRestore();
        // a started change can be finished for days, not the link's 15 minutes
        expect(kv.m.get(`pro:chg:${t}`)!.exp! - Date.now()).toBeGreaterThan(6 * 86_400_000);
        // sub_p moved in Stripe; its webhook wrote the new address's row with the Pro part only
        expect(SUBS.sub_p.metadata.gop_email).toBe('new@example.com');
        await updateEntitlement('new@example.com', () => ({ tier: 'pro', expires: future(62), sub: 'sub_p' }));
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        const ent = await kv.get('pro:ent:new@example.com', 'json');
        expect([ent.sub, ent.plusSub]).toEqual(['sub_p', 'sub_l']);
        // the team and add-ons, sold by invoice, survive the webhook's bare part
        expect([ent.team, ent.addons]).toEqual(['333', ['portal']]);
        // the retry still counts sub_p, which already names the new address, as this change's own
        expect(Object.keys(await kv.get('bill:subs:new@example.com', 'json')).sort()).toEqual(['sub_l', 'sub_p', 'sub_x']);
        expect(await kv.get('pro:ent:old@example.com')).toBeNull();
    });

    test('an invoiced plan with no subscription (Program, add-ons) moves whole', async () => {
        SUBS = {};
        await kv.put('pro:ent:old@example.com', JSON.stringify({ tier: 'program', expires: future(300), team: '333', addons: ['portal'] }));
        const t = await startEmailChange('old@example.com', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(await kv.get('pro:ent:new@example.com', 'json')).toMatchObject({ tier: 'program', team: '333', addons: ['portal'] });
        expect(calls.map((c) => c.path)).toEqual(['/gop/forget']);  // nothing in Stripe; the sign-in log's rows move
    });

    test('a move waits for a newly recorded hold before changing Stripe ownership', async () => {
        await seedOld();
        await withEntitlementWrites(['old@example.com'], writes => updateHold(writes, 'sub_p', () =>
            ({ refunds: [], disputes: ['dp_1'], lost: [], closed: [], refundedAt: 0 })));
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const get = kv.get.bind(kv);
        const stale = vi.spyOn(kv, 'get').mockImplementation((k, type) => k === 'bill:hold:sub_p' ? Promise.resolve(null) : get(k, type));
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-busy');
        stale.mockRestore();
        expect(SUBS.sub_p.metadata.gop_email).toBe('old@example.com');
        expect(await kv.get('pro:ent:new@example.com')).toBeNull();
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect((await kv.get('pro:ent:new@example.com', 'json')).sub).not.toBe('sub_p');
    });

    test('a refunded or disputed subscription moves held: the move never gives its access back', async () => {
        await seedOld();
        await kv.put('bill:hold:sub_p', JSON.stringify({ refunds: ['ch_1'], disputes: [], lost: [], refundedAt: 1 }));
        const t = await startEmailChange('old@example.com', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        // unheld, the move grants sub_p's pro (the test above); held, its part is gone and the other subscriptions' stay
        const ent = await kv.get('pro:ent:new@example.com', 'json');
        expect(ent.tier).not.toBe('pro');
        expect(ent.sub).not.toBe('sub_p');
        expect(ent.plusSub).toBe('sub_l');
        expect(await kv.get('bill:hold:sub_p', 'json')).toMatchObject({ refunds: ['ch_1'] });  // keyed by subscription: it moves with it
    });

    test("a key without write access is logged as an error, not a hiccup; nothing moves", async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/subscriptions/sub_p', status: 403 };
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        expect(err.mock.calls.flat().join(' ')).toContain('403');
        err.mockRestore();
        expect(await kv.get('pro:ent:new@example.com')).toBeNull();
    });

    test('contention during the destination write returns busy and preserves the old row for retry', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const put = kv.put.bind(kv);
        const blocked = vi.spyOn(kv, 'put').mockImplementation((k, ...args) =>
            k === 'pro:ent:new@example.com' ? Promise.reject(new Error('KV PUT failed: 429 Too Many Requests')) : put(k, ...args));
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-busy');
        blocked.mockRestore();
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
        expect(await kv.get('pro:ent:new@example.com')).toBeNull();
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
    });

    test('two links from one address: only one change runs; the other waits for it, then finds nothing to move', async () => {
        await seedOld();
        const [t1, t2] = [await startEmailChange('old@example.com', 'new@example.com'), await startEmailChange('old@example.com', 'other@example.com')];
        const results = (await Promise.all([confirm(t1, 'old@example.com'), confirm(t2, 'old@example.com')])).map(note).sort();
        expect(results).toEqual(['email-busy', 'email-done']);
        const gotIt = (await kv.get('pro:ent:new@example.com')) !== null ? 'new' : 'other';
        expect(await kv.get(`pro:ent:${gotIt === 'new' ? 'other' : 'new'}@example.com`)).toBeNull();
        expect(new Set(Object.values(SUBS).filter((s) => s.status !== 'canceled').map((s) => s.metadata.gop_email))).toEqual(new Set([`${gotIt}@example.com`]));
    });

    test('a failed subscription preflight releases its locks and rechecks a newly occupied destination', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        SUBS.sub_l.status = 'unknown';
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        expect(calls).toEqual([]);
        for (const email of ['old@example.com', 'new@example.com']) {
            expect(memEnv.PRO_BUCKET.m.has(`chg/lock/${await sha256Hex(email)}.json`)).toBe(false);
        }
        SUBS.sub_l.status = 'active';
        await kv.put('pro:cust:new@example.com', 'cus_other');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-taken');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:cust:new@example.com')).toBe('cus_other');
    });

    test.each([false, true])('revalidates a destination held by another token (started=%s)', async started => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const other = await startEmailChange('b@example.com', 'new@example.com');
        if (started) await kv.put(`pro:chg:${t}`, JSON.stringify({ from: 'old@example.com', to: 'new@example.com', started }));
        const source = `chg/lock/${await sha256Hex('old@example.com')}.json`;
        const destination = `chg/lock/${await sha256Hex('new@example.com')}.json`;
        await memEnv.PRO_BUCKET.put(source, t);
        await memEnv.PRO_BUCKET.put(destination, other);
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-busy');
        expect(calls).toEqual([]);
        expect(memEnv.PRO_BUCKET.m.get(destination)?.v).toBe(other);
        expect(await kv.get('pro:ent:new@example.com')).toBeNull();
    });

    test('a duplicate click cannot treat an unfinished preflight as an approved move', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        for (const email of ['old@example.com', 'new@example.com']) {
            await memEnv.PRO_BUCKET.put(`chg/lock/${await sha256Hex(email)}.json`, t);
        }
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-busy');
        expect(calls).toEqual([]);
    });

    test('a failed cleanup can be retried once without admitting a concurrent confirmation', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const destination = `chg/lock/${await sha256Hex('new@example.com')}.json`;
        const bucket = memEnv.PRO_BUCKET;
        const put = bucket.put.bind(bucket);
        const unavailable = vi.spyOn(bucket, 'put').mockImplementation(async (key, ...rest) => {
            if (key === destination) throw new Error('unavailable');
            return put(key, ...rest);
        });
        const cleanup = vi.spyOn(bucket, 'delete').mockRejectedValue(new Error('unavailable'));
        try {
            expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        } finally {
            unavailable.mockRestore();
            cleanup.mockRestore();
        }
        expect(calls).toEqual([]);
        const results = await Promise.all([confirm(t, 'old@example.com'), confirm(t, 'old@example.com')]);
        expect(results.map(note).sort()).toEqual(['email-busy', 'email-done']);
        expect(calls.filter(c => c.path === '/v1/subscriptions/sub_l')).toHaveLength(1);
    });

    test('a committed change with its KV token still present only prompts a fresh sign-in', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const del = kv.delete.bind(kv);
        const spy = vi.spyOn(kv, 'delete').mockImplementation(async key => {
            if (key === `pro:chg:${t}`) throw new Error('unavailable');
            return del(key);
        });
        try { expect(note(await confirm(t, 'old@example.com'))).toBe('email-done'); }
        finally { spy.mockRestore(); }
        expect(await kv.get(`pro:chg:${t}`, 'json')).toMatchObject({ started: true });
        calls = [];
        const before = await kv.get('pro:ent:new@example.com');
        for (const who of [null, 'old@example.com']) {
            const response = await confirm(t, who);
            expect(response.headers.get('set-cookie')).toBeNull();
            expect(response.headers.get('cache-control')).toBe('no-store');
            expect(response.status).toBe(200);
            const html = await response.text();
            expect(html).toContain('Sign in with your new address');
            expect(html).not.toContain('id="account-email-confirm"');
        }
        expect(calls).toEqual([]);
        expect(await kv.get('pro:ent:new@example.com')).toBe(before);
        expect(await kv.get('pro:ent:old@example.com')).toBeNull();
        const { default: Page } = await import('../src/pages/account/email.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const render = (query: string) => container.renderToString(Page, {
            request: new Request('https://gameonpaper.com/account/email?' + query), locals: { preview: true } as any,
        });
        const body = await render('t=' + t);
        expect(body).toContain('Sign in with your new address');
        expect(body).toContain('href="/pro/login"');
        expect(body).not.toContain('id="account-email-confirm"');
        expect(body).not.toContain('new@example.com');
        expect(await render('moved=1')).not.toContain('Sign in with your new address');
    });

    test('a change half-done holds the address until its own link finishes it', async () => {
        await seedOld();
        const t1 = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/subscriptions/sub_l', status: 500 };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t1, 'old@example.com'))).toBe('email-retry');
        warn.mockRestore();
        const t2 = await startEmailChange('old@example.com', 'other@example.com');
        expect(note(await confirm(t2, 'old@example.com'))).toBe('email-busy');
        expect(SUBS.sub_l.metadata.gop_email).toBe('old@example.com');
        // even with the started mark unseen (KV read stale), the lock says this change is the one running
        await kv.put(`pro:chg:${t1}`, JSON.stringify({ from: 'old@example.com', to: 'new@example.com' }));
        await updateEntitlement('new@example.com', () => ({ tier: 'pro', expires: future(62), sub: 'sub_p' }));
        expect(note(await confirm(t1, 'old@example.com'))).toBe('email-done');
        expect(SUBS.sub_l.metadata.gop_email).toBe('new@example.com');
    });

    test('a change started before the replication marker was added can still finish', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/subscriptions/sub_l', status: 500 };
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        await memEnv.PRO_BUCKET.delete(`auth/chg/${await sha256Hex(t)}.json`);
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(SUBS.sub_l.metadata.gop_email).toBe('new@example.com');
    });

    test('a change needs a sign-in from the last hour', async () => {
        await seedOld();
        const r = await profile({
            request: new Request('https://gameonpaper.com/account/profile', {
                method: 'POST', body: new URLSearchParams({ action: 'email', email: 'new@example.com' }),
                headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: await cookie('old@example.com', Math.floor(Date.now() / 1000) - 2 * 3_600) },
            }),
            locals: { preview: true },
        } as any);
        expect(note(r)).toBe('email-reauth');
        expect(mails).toEqual([]);
    });

    test("the new address can't be another account's destination at the same time", async () => {
        await seedOld();
        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'plus', expires: future(100) }));
        const ta = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/subscriptions/sub_l', status: 500 };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(ta, 'old@example.com'))).toBe('email-retry');
        warn.mockRestore();
        const tb = await startEmailChange('b@example.com', 'new@example.com');
        expect(note(await confirm(tb, 'b@example.com'))).toBe('email-busy');
        expect(await kv.get('pro:ent:b@example.com')).not.toBeNull();
        // and a lock it couldn't take isn't dropped: the first change still holds the new address
        expect(note(await confirm(tb, 'b@example.com'))).toBe('email-busy');
    });

    test("a subscription at the new address whose webhook hasn't landed makes it taken; a lapsed row doesn't", async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        SUBS.sub_n = sub('sub_n', 'gop_plus_monthly', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-taken');
        // a refused change lets go of both addresses: another account isn't told the new one is busy
        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'plus', expires: future(100) }));
        expect(note(await confirm(await startEmailChange('b@example.com', 'new@example.com'), 'b@example.com'))).toBe('email-taken');
        delete SUBS.sub_n;
        await updateEntitlement('new@example.com', () => ({ tier: 'plus', expires: future(-5) }));
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
    });

    test('a retry finishes a subscription the first try moved that the row never named', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/customers/cus_old', status: 500 };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        warn.mockRestore();
        expect(SUBS.sub_x.metadata.gop_email).toBe('new@example.com');
        calls = [];
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(calls.map((c) => c.path)).toContain('/v1/customers/cus_x');
        expect(Object.keys(await kv.get('bill:subs:new@example.com', 'json'))).toContain('sub_x');
    });

    test("the old address's open checkout is expired, not moved; one paid but not yet landed makes the move wait", async () => {
        await seedOld();
        await kv.put('bill:open:old@example.com', JSON.stringify(['cs_open']));
        CHECKOUT.cs_open = 'open';
        const t = await startEmailChange('old@example.com', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(calls.map((c) => c.path)).toContain('/v1/checkout/sessions/cs_open/expire');
        expect(await kv.get('bill:open:new@example.com')).toBeNull();
        expect(await kv.get('bill:open:old@example.com')).toBeNull();

        kv.m.clear(); memEnv.PRO_BUCKET.m.clear(); calls = [];
        await seedOld();
        await kv.put('bill:open:old@example.com', JSON.stringify(['cs_paid']));
        CHECKOUT.cs_paid = 'complete';
        const t2 = await startEmailChange('old@example.com', 'new2@example.com');
        expect(note(await confirm(t2, 'old@example.com'))).toBe('email-retry');
        expect(calls.filter((c) => c.path.startsWith('/v1/subscriptions/'))).toEqual([]);
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
    });

    test("the new address's leftover counter doesn't reset the old one's count", async () => {
        await seedOld();
        await memEnv.PRO_BUCKET.put(`quota/dl/${await sha256Hex('new@example.com')}.json`, '{"day":"2026-12-06","n":1}');
        const t = await startEmailChange('old@example.com', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(memEnv.PRO_BUCKET.m.get(`quota/dl/${await sha256Hex('new@example.com')}.json`)!.v).toContain('"n":40');
    });

    test('a refused token write answers email-failed, not a 500', async () => {
        const put = kv.put.bind(kv);
        vi.spyOn(kv, 'put').mockImplementation(async (k, ...rest) => { if (k.startsWith('pro:chg:')) throw new Error('429'); return put(k, ...rest); });
        expect(note(await post({ action: 'email', email: 'new@example.com' }, 'old@example.com'))).toBe('email-failed');
        vi.restoreAllMocks();
        expect(mails).toEqual([]);
    });

    test('the daily cap holds against a burst', async () => {
        const ok = await Promise.all(Array.from({ length: 6 }, () => claimChangeSend('old@example.com')));
        expect(ok.filter(Boolean)).toHaveLength(3);
    });

    test('merging two rows keeps the higher tier, and the team from a part of the same tier', () => {
        const program = { tier: 'program', expires: future(300), team: '333', addons: ['portal'] };
        expect(mergeEntitlementRows({ tier: 'analyst', expires: future(400), sub: 'sub_a' }, program)).toMatchObject({ tier: 'program', team: '333' });
        expect(mergeEntitlementRows({ tier: 'pro', expires: future(62), sub: 'sub_p' }, { tier: 'pro', expires: future(30), sub: 'sub_p', team: '333', addons: ['portal'] }))
            .toMatchObject({ tier: 'pro', sub: 'sub_p', team: '333', addons: ['portal'] });
    });

    test('the confirm page sends no Referer and never caches', async () => {
        const { default: Page } = await import('../src/pages/account/email.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const r = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/account/email?t=${'a'.repeat(64)}`, { headers: { cookie: await cookie('old@example.com') } }), locals: { preview: true } as any });
        expect(r.headers.get('referrer-policy')).toBe('no-referrer');
        expect(r.headers.get('cache-control')).toBe('no-store');
        expect(await r.text()).toContain('id="account-email-confirm"');
    });

    test("a refused sign-out write for the old address fails before anything there is removed; the link retries it", async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const put = kv.put.bind(kv);
        const spy = vi.spyOn(kv, 'put').mockImplementation(async (k, ...rest) => { if (k === 'pro:since:old@example.com') throw new Error('429'); return put(k, ...rest); });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        spy.mockRestore(); warn.mockRestore();
        for (const k of ['pro:ent', 'pro:acct', 'pro:board']) expect(await kv.get(`${k}:old@example.com`), k).not.toBeNull();
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(await kv.get('pro:since:old@example.com')).not.toBeNull();
        expect(await kv.get('pro:ent:old@example.com')).toBeNull();
    });

    test('Stripe down: nothing moves, and the same link finishes it later', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        stripeDown = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        warn.mockRestore();
        expect(await kv.get('pro:ent:new@example.com')).toBeNull();
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
        stripeDown = false;
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(await kv.get('pro:ent:new@example.com')).not.toBeNull();
    });
});

describe('cache key', () => {
    test('/account and /billing URLs are left exactly as requested', () => {
        for (const u of ['https://gameonpaper.com/account/email?t=abc', 'https://gameonpaper.com/account?profile=email-sent&x=1', 'https://gameonpaper.com/billing/success?session_id=cs_test_1']) {
            expect(keyedRequest(new Request(u)).url).toBe(u);
        }
    });
});
