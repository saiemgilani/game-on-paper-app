/**
 * The account page (lane G7) and the Stripe Customer Portal route: who sees what, the usage counters, and where
 * "Manage billing" goes. In-memory KV and R2; a fake Stripe on fetch.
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
import { exportQuotaKey } from '../src/resources/plus';
import { GET as portal } from '../src/pages/billing/portal';

const kv = memEnv.SESSION;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const cookie = async (email: string) => `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`;
let calls: string[] = [];

beforeEach(() => {
    kv.m.clear();
    memEnv.PRO_BUCKET.m.clear();
    calls = [];
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', ADMIN_PASS: 'test-secret', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`);
        if (String(url).endsWith('/v1/billing_portal/sessions')) return new Response(JSON.stringify({ url: 'https://billing.stripe.com/p/session/x' }));
        throw new Error(`unexpected fetch: ${url}`);
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of Object.keys(secrets)) delete secrets[k];
});

describe('GET /billing/portal', () => {
    const open = async (email: string | null, preview = true) => portal({
        request: new Request('https://gameonpaper.com/billing/portal', { headers: email ? { cookie: await cookie(email) } : {} }),
        locals: { preview },
    } as any);

    test('flags off: not found; signed out: to sign-in; no Checkout customer: back to /account with why', async () => {
        expect((await open('a@example.com', false)).status).toBe(404);
        expect((await open(null)).headers.get('location')).toBe('/pro/login');
        expect((await open('a@example.com')).headers.get('location')).toBe('/account?billing=none');
        expect(calls).toEqual([]);
    });

    test("a Checkout buyer goes to their own Portal session, returning to /account", async () => {
        await kv.put('pro:cust:a@example.com', 'cus_a');
        const r = await open('a@example.com');
        expect(r.status).toBe(303);
        expect(r.headers.get('location')).toBe('https://billing.stripe.com/p/session/x');
        expect(r.headers.get('cache-control')).toBe('no-store');
        expect(calls[0]).toContain('customer=cus_a');
        expect(calls[0]).toContain(`return_url=${encodeURIComponent('https://gameonpaper.com/account')}`);
    });
});

describe('/account', () => {
    const render = async (email: string | null, preview = true) => {
        const { default: Page } = await import('../src/pages/account.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToResponse(Page, {
            request: new Request('https://gameonpaper.com/account', { headers: email ? { cookie: await cookie(email) } : {} }),
            locals: { preview } as any,
        });
    };

    test('flags off: not found; signed out: to sign-in', async () => {
        // the container can't serve the rewrite target; that it asks for /404 is the check
        await expect(render('a@example.com', false)).rejects.toThrow('/404');
        expect((await render(null)).headers.get('location')).toBe('/pro/login');
    });

    test('an Analyst shows tier, team, add-ons, paid Plus, and the counters used', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'analyst', expires: future(20), team: 'State', addons: ['portal'],
            sub: 'sub_secret', plusExpires: future(300) }));
        const today = new Date().toISOString().slice(0, 10);
        const crypto = await import('node:crypto');
        const sha = crypto.createHash('sha256').update('a@example.com').digest('hex');
        await memEnv.PRO_BUCKET.put(`quota/dl/${sha}.json`, JSON.stringify({ day: today, n: 7, month: today.slice(0, 7), pdf: 3 }));
        await memEnv.PRO_BUCKET.put(await exportQuotaKey('a@example.com'), JSON.stringify({ day: today, n: 4 }));
        const html = await (await render('a@example.com')).text();
        // a Checkout part shows its paid period's end, three days before access ends; a hand-made one its own date
        expect(html).toContain(`Analyst, State, through ${new Date(Date.parse(future(20)) - 3 * 86_400_000).toISOString().slice(0, 10)}`);
        expect(html).toContain('Portal Board');
        expect(html).toContain(`Plus, through ${future(300).slice(0, 10)}`);
        expect(html).toMatch(/Downloads today<\/th><td[^>]*>7 of 150/);
        expect(html).toMatch(/PDFs this month<\/th><td[^>]*>3 of 10/);
        expect(html).toMatch(/CSV exports today<\/th><td[^>]*>4 of 100/);
        expect(html).toContain('href="/billing/portal"');
        expect(html).not.toContain('sub_secret');
    });

    test('a usage storage outage hides the counters, not the plan or the billing link', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(20) }));
        vi.spyOn(memEnv.PRO_BUCKET, 'get').mockRejectedValue(new Error('R2 down'));
        const html = await (await render('a@example.com')).text();
        expect(html).toContain(`Pro, through ${future(20).slice(0, 10)}`);
        expect(html).not.toContain('Downloads today');
        expect(html).not.toContain('CSV exports today');
        expect(html).toContain('href="/billing/portal"');
        vi.restoreAllMocks();
    });

    test('a lapsed subscriber still gets the page, with no plan and the way back', async () => {
        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'plus', expires: future(-2) }));
        const html = await (await render('b@example.com')).text();
        expect(html).toContain('No active plan');
        delete secrets.STRIPE_SECRET_KEY;
        expect(await (await render('b@example.com')).text()).not.toContain('/billing/portal');
    });
});
