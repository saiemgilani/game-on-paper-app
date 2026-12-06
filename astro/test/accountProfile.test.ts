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

import { memEnv } from './helpers/memKV';
import { mintProCookie, PRO_COOKIE, verifyProCookie } from '../src/utils/pro';
import { cleanName, parseAccount } from '../src/utils/account';
import { readAccount, recordSignIn, startEmailChange } from '../src/resources/account';
import { claimLoginSend, sha256Hex } from '../src/resources/pro';
import { POST as profile } from '../src/pages/account/profile';
import { keyedRequest } from '../src/utils/cacheKey';

const kv = memEnv.SESSION;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
let calls: { path: string; body: string }[] = [];
let mails: any[] = [];
let stripeDown = false;
/** Stripe's subscriptions, by id; a write to metadata lands here, as it would in Stripe. */
let SUBS: Record<string, any> = {};
/** The path of a write to fail once, and with what status. */
let failOnce: { path: string; status: number } | null = null;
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
    SUBS = {
        sub_p: sub('sub_p', 'gop_pro_monthly', 'old@example.com'),
        sub_l: sub('sub_l', 'gop_plus_annual', 'old@example.com'),
        // a second purchase the row doesn't name, and an ended one: found by Stripe's search
        sub_x: sub('sub_x', 'gop_analyst_monthly', 'old@example.com'),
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
            return json({ data: Object.values(SUBS).filter((s) => s.metadata.gop_email === who) });
        }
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

const cookie = async (email: string) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`;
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
    await kv.put('plus:teams:old@example.com:cfb', '["333"]');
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
        const r = await confirm(t, 'old@example.com');
        expect(r.status).toBe(303);
        expect(note(r)).toBe('email-done');
        // each live subscription's metadata (what the webhook keys on), the search's second purchase too but not
        // the ended one; and the customer's email (receipts)
        expect(calls.map((c) => c.path).sort()).toEqual(['/v1/customers/cus_old', '/v1/subscriptions/sub_l', '/v1/subscriptions/sub_p', '/v1/subscriptions/sub_x']);
        expect(calls.find((c) => c.path === '/v1/subscriptions/sub_p')!.body).toContain('metadata%5Bgop_email%5D=new%40example.com');
        expect(calls.find((c) => c.path === '/v1/customers/cus_old')!.body).toContain('email=new%40example.com');
        for (const k of ['pro:ent', 'pro:cust', 'bill:subs', 'pro:acct', 'pro:board']) {
            expect(await kv.get(`${k}:new@example.com`)).not.toBeNull();
            expect(await kv.get(`${k}:old@example.com`)).toBeNull();
        }
        expect(await kv.get('plus:teams:new@example.com:cfb')).toBe('["333"]');
        // the plan: Stripe's fresh period, not the old row's stale date
        const ent = await kv.get('pro:ent:new@example.com', 'json');
        expect(ent.tier).toBe('pro');
        expect(Date.parse(ent.expires)).toBeGreaterThan(Date.now() + 59 * 86_400_000);
        expect(ent.plusSub).toBe('sub_l');
        // the download counter moved: a new address is no new quota
        expect(memEnv.PRO_BUCKET.m.has(`quota/dl/${await sha256Hex('new@example.com')}.json`)).toBe(true);
        expect(memEnv.PRO_BUCKET.m.has(`quota/dl/${await sha256Hex('old@example.com')}.json`)).toBe(false);
        // the old address is told
        expect(mails.map((m) => m.to[0])).toEqual(['old@example.com']);
        // another link from the old address, spent afterwards, has nothing left to move
        const t2 = await startEmailChange('old@example.com', 'other@example.com');
        expect(note(await confirm(t2, 'old@example.com'))).toBe('email-expired');
        expect(await kv.get('plus:teams:old@example.com:cfb')).toBeNull();
        expect(await kv.get(`pro:chg:${t}`)).toBeNull();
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
        await kv.delete('pro:ent:new@example.com');
        await kv.put('pro:cust:new@example.com', 'cus_new');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-taken');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:cust:new@example.com')).toBe('cus_new');
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
    });

    test('a failure part-way is finished by the same link, even after a webhook wrote part of the new row', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        failOnce = { path: '/v1/subscriptions/sub_l', status: 500 };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-retry');
        warn.mockRestore();
        // sub_p moved in Stripe; its webhook wrote the new address's row with the Pro part only
        expect(SUBS.sub_p.metadata.gop_email).toBe('new@example.com');
        await kv.put('pro:ent:new@example.com', JSON.stringify({ tier: 'pro', expires: future(62), sub: 'sub_p' }));
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        const ent = await kv.get('pro:ent:new@example.com', 'json');
        expect([ent.sub, ent.plusSub]).toEqual(['sub_p', 'sub_l']);
        expect(await kv.get('pro:ent:old@example.com')).toBeNull();
    });

    test('an invoiced plan with no subscription (Program, add-ons) moves whole', async () => {
        SUBS = {};
        await kv.put('pro:ent:old@example.com', JSON.stringify({ tier: 'program', expires: future(300), team: '333', addons: ['portal'] }));
        const t = await startEmailChange('old@example.com', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-done');
        expect(await kv.get('pro:ent:new@example.com', 'json')).toMatchObject({ tier: 'program', team: '333', addons: ['portal'] });
        expect(calls).toEqual([]);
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

    test('the confirm page sends no Referer and never caches', async () => {
        const { default: Page } = await import('../src/pages/account/email.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const r = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/account/email?t=${'a'.repeat(64)}`, { headers: { cookie: await cookie('old@example.com') } }), locals: { preview: true } as any });
        expect(r.headers.get('referrer-policy')).toBe('no-referrer');
        expect(r.headers.get('cache-control')).toBe('no-store');
        expect(await r.text()).toContain('id="account-email-confirm"');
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
