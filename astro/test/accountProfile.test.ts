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
import { POST as profile } from '../src/pages/account/profile';
import { keyedRequest } from '../src/utils/cacheKey';

const kv = memEnv.SESSION;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
let calls: { path: string; body: string }[] = [];
let mails: any[] = [];
let stripeDown = false;

beforeEach(() => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    calls = [];
    mails = [];
    stripeDown = false;
    memEnv.RESEND_API_KEY = 're_test';
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const u = new URL(String(url));
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
        if (u.hostname === 'api.resend.com') { mails.push(JSON.parse(String(init?.body))); return json({ id: 'm1' }); }
        calls.push({ path: u.pathname, body: String(init?.body ?? '') });
        if (stripeDown) return json({ error: { message: 'down' } }, 500);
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

    test('an invalid or same address is refused; a second request within the minute waits', async () => {
        expect(note(await post({ action: 'email', email: 'not-an-email' }, 'old@example.com'))).toBe('email-invalid');
        expect(note(await post({ action: 'email', email: 'OLD@example.com' }, 'old@example.com'))).toBe('email-invalid');
        expect(note(await post({ action: 'email', email: 'new@example.com' }, 'old@example.com'))).toBe('email-sent');
        expect(note(await post({ action: 'email', email: 'new@example.com' }, 'old@example.com'))).toBe('email-wait');
        expect(mails).toHaveLength(1);
    });

    test('the link moves every row, Stripe first, and signs this browser in as the new address', async () => {
        await seedOld();
        const t = await startEmailChange('old@example.com', 'new@example.com');
        const r = await confirm(t, 'old@example.com');
        expect(r.status).toBe(303);
        expect(note(r)).toBe('email-done');
        // each subscription's metadata (what the webhook keys on) and the customer's email (receipts)
        expect(calls.map((c) => c.path).sort()).toEqual(['/v1/customers/cus_old', '/v1/subscriptions/sub_l', '/v1/subscriptions/sub_p']);
        expect(calls.find((c) => c.path === '/v1/subscriptions/sub_p')!.body).toContain('metadata%5Bgop_email%5D=new%40example.com');
        expect(calls.find((c) => c.path === '/v1/customers/cus_old')!.body).toContain('email=new%40example.com');
        for (const k of ['pro:ent', 'pro:cust', 'bill:subs', 'pro:acct', 'pro:board']) {
            expect(await kv.get(`${k}:new@example.com`)).not.toBeNull();
            expect(await kv.get(`${k}:old@example.com`)).toBeNull();
        }
        expect(await kv.get('plus:teams:new@example.com:cfb')).toBe('["333"]');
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
        await kv.put('pro:cust:new@example.com', 'cus_new');
        const t = await startEmailChange('old@example.com', 'new@example.com');
        expect(note(await confirm(t, 'old@example.com'))).toBe('email-taken');
        expect(calls).toEqual([]);
        expect(await kv.get('pro:cust:new@example.com')).toBe('cus_new');
        expect(await kv.get('pro:ent:old@example.com')).not.toBeNull();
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
