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
    const open = async (email: string | null, preview = true, query = '') => portal({
        request: new Request(`https://gameonpaper.com/billing/portal${query}`, { headers: email ? { cookie: await cookie(email) } : {} }),
        locals: { preview },
    } as any);

    test('flags off: not found; signed out: to sign-in; no Checkout customer: back to /account with why', async () => {
        expect((await open('a@example.com', false)).status).toBe(404);
        const out = await open(null);
        expect(out.headers.get('location')).toBe('/pro/login');
        // the sign-in then lands on /account, where the Portal link is
        expect(out.headers.get('set-cookie')).toMatch(/^gop_plus_next=%2Faccount; Path=\/; Max-Age=1800;/);
        // with Pro alone on, the sign-in lands on /pro, so no return is promised
        const proOnly = await portal({ request: new Request('https://gameonpaper.com/billing/portal'), locals: { flagOverrides: { pro: true, 'gop-plus': false } } } as any);
        expect(proOnly.headers.get('location')).toBe('/pro/login');
        expect(proOnly.headers.get('set-cookie')).toBeNull();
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

describe('GET /billing/portal?change=', () => {
    const open = async (email: string, query: string) => portal({
        request: new Request(`https://gameonpaper.com/billing/portal${query}`, { headers: { cookie: await cookie(email) } }),
        locals: { preview: true },
    } as any);
    const body = (i: number) => new URLSearchParams(calls[i].split(' ').slice(2).join(' '));
    beforeEach(async () => {
        await kv.put('pro:cust:a@example.com', 'cus_a');
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_pro' }));
    });

    test("opens the plan-change page for that part's subscription, taken from the row, returning with a note", async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'plus', expires: future(200), sub: 'sub_plus' }));
        expect((await open('a@example.com', '?change=plus')).headers.get('location')).toBe('https://billing.stripe.com/p/session/x');
        const b = body(0);
        expect(b.get('customer')).toBe('cus_a');
        expect(b.get('flow_data[type]')).toBe('subscription_update');
        expect(b.get('flow_data[subscription_update][subscription]')).toBe('sub_plus');
        expect(b.get('flow_data[after_completion][redirect][return_url]')).toBe('https://gameonpaper.com/account?billing=changed');
        calls = [];
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_pro' }));
        await open('a@example.com', '?change=pro');
        expect(body(0).get('flow_data[subscription_update][subscription]')).toBe('sub_pro');
    });

    test('a typed URL gets no switch the page hides: Pro and Plus on two subscriptions, or Plus beside a live Pro', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_pro', plusExpires: future(200), plusSub: 'sub_plus' }));
        for (const q of ['?change=pro', '?change=plus']) {
            calls = [];
            await open('a@example.com', q);
            expect(body(0).has('flow_data[type]'), q).toBe(false);
        }
        // one subscription carrying both: Pro may switch, Plus may not
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_pro', plusExpires: future(200), plusSub: 'sub_pro' }));
        calls = [];
        await open('a@example.com', '?change=pro');
        expect(body(0).get('flow_data[subscription_update][subscription]')).toBe('sub_pro');
        calls = [];
        await open('a@example.com', '?change=plus');
        expect(body(0).has('flow_data[type]')).toBe(false);
    });

    test('no request parameter picks the subscription: an unknown part or injected flow fields open the plain Portal', async () => {
        await open('a@example.com', `?change=other&${encodeURIComponent('flow_data[subscription_update][subscription]')}=sub_x`);
        expect(body(0).has('flow_data[type]')).toBe(false);
        expect(calls[0]).not.toContain('sub_x');
        // a valid part with a subscription offered beside it: the row's id is used, the offered one never sent
        calls = [];
        await open('a@example.com', `?change=pro&sub=sub_evil&subscription=sub_evil&${encodeURIComponent('flow_data[subscription_update][subscription]')}=sub_evil`);
        expect(body(0).get('flow_data[subscription_update][subscription]')).toBe('sub_pro');
        expect(calls[0]).not.toContain('sub_evil');
        // another address's row is never read: b@ has a customer but no row of its own
        await kv.put('pro:cust:b@example.com', 'cus_b');
        calls = [];
        await open('b@example.com', '?change=pro');
        expect(body(0).get('customer')).toBe('cus_b');
        expect(body(0).has('flow_data[type]')).toBe(false);
    });

    test('Stripe refuses the flow (a subscription set to end): the whole Portal instead', async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
            calls.push(`${init.method ?? 'GET'} ${url} ${init.body ?? ''}`);
            const flow = String(init.body).includes('flow_data');
            return new Response(JSON.stringify(flow ? { error: { message: 'cannot update' } } : { url: 'https://billing.stripe.com/p/session/y' }), { status: flow ? 400 : 200 });
        }));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect((await open('a@example.com', '?change=pro')).headers.get('location')).toBe('https://billing.stripe.com/p/session/y');
        expect(calls).toHaveLength(2);
        expect(body(1).has('flow_data[type]')).toBe(false);
        warn.mockRestore();
    });

    test('a session without a url, or a server error, goes back to /account to retry (no "undefined" redirect)', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({}))));
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect((await open('a@example.com', '?change=pro')).headers.get('location')).toBe('/account?billing=retry');
        const down = vi.fn(async () => new Response(JSON.stringify({ error: { message: 'down' } }), { status: 500 }));
        vi.stubGlobal('fetch', down);
        expect((await open('a@example.com', '?change=pro')).headers.get('location')).toBe('/account?billing=retry');
        expect(down).toHaveBeenCalledTimes(1);  // an outage is not a refused flow: no second session
        err.mockRestore();
    });
});

describe('/account', () => {
    const render = async (email: string | null, preview = true, locals: object = { preview }) => {
        const { default: Page } = await import('../src/pages/account.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToResponse(Page, {
            request: new Request('https://gameonpaper.com/account', { headers: email ? { cookie: await cookie(email) } : {} }),
            locals: locals as any,
        });
    };

    test('flags off: not found; signed out: to sign-in', async () => {
        // the container can't serve the rewrite target; that it asks for /404 is the check
        await expect(render('a@example.com', false)).rejects.toThrow('/404');
        const out = await render(null);
        expect(out.headers.get('location')).toBe('/pro/login');
        expect(out.headers.get('set-cookie')).toMatch(/^gop_plus_next=%2Faccount; /);
        const proOnly = await render(null, true, { flagOverrides: { pro: true, 'gop-plus': false } });
        expect(proOnly.headers.get('location')).toBe('/pro/login');
        expect(proOnly.headers.get('set-cookie')).toBeNull();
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

    test("'plus-gold-logo': the plan sets or drops the Header's Plus hint; signing out always drops it", async () => {
        const { PLUS_HINT_CLEAR, plusHintSync } = await import('../src/utils/plusLogo');
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'plus', expires: future(200) }));
        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'plus', expires: future(-2) }));
        const plus = await (await render('a@example.com')).text();
        const lapsed = await (await render('b@example.com')).text();
        expect(plus).toContain(`<script>${plusHintSync(true)}</script>`);
        expect(lapsed).toContain(`<script>${plusHintSync(false)}</script>`);
        for (const html of [plus, lapsed]) expect(html).toContain(`action="/pro/logout" class="ms-auto mb-0 d-flex align-items-center gap-2" onsubmit="${PLUS_HINT_CLEAR}">`);
    });

    test('a lapsed subscriber still gets the page, with no plan and the way back', async () => {
        await kv.put('pro:ent:b@example.com', JSON.stringify({ tier: 'plus', expires: future(-2) }));
        const html = await (await render('b@example.com')).text();
        expect(html).toContain('No active plan');
        delete secrets.STRIPE_SECRET_KEY;
        expect(await (await render('b@example.com')).text()).not.toContain('/billing/portal');
    });
});

describe('/account subscription status', () => {
    const render = async (email: string) => {
        const { default: Page } = await import('../src/pages/account.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return (await container.renderToResponse(Page, {
            request: new Request('https://gameonpaper.com/account', { headers: { cookie: await cookie(email) } }),
            locals: { preview: true } as any,
        })).text();
    };
    const END = Math.floor(Date.now() / 1000) + 40 * 86_400;
    const endDay = new Date(END * 1000).toISOString().slice(0, 10);
    const view = (o: object = {}) => ({ status: 'active', plan: 'gop_pro_monthly', periodEnd: END,
        cancelAtPeriodEnd: false, cancelAt: null, customer: 'cus_a', at: Date.now(), ...o });

    test('a renewing plan says when it renews; a canceled one when it ends; ids never shown', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view() }));
        let html = await render('a@example.com');
        expect(html).toMatch(new RegExp(`id="account-pro-status"[^>]*>Active: renews on ${endDay}\.`));
        expect(html).not.toContain('sub_p');
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view({ cancelAtPeriodEnd: true }) }));
        html = await render('a@example.com');
        expect(html).toContain(`Active, canceled: ends on ${endDay}.`);
        expect(html).not.toContain('renews on');
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view({ status: 'past_due' }) }));
        expect(await render('a@example.com')).toContain('Payment failed.');
    });

    test('a hand-made plan (no subscription) shows no status line; Plus beside Pro gets its own', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'program', expires: future(30), plusExpires: future(200), plusSub: 'sub_l' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_l: view({ plan: 'gop_plus_annual', cancelAt: END + 50 * 86_400 }) }));
        const html = await render('a@example.com');
        expect(html).not.toContain('account-pro-status');
        expect(html).toMatch(new RegExp(`Plus status</th><td[^>]*id="account-plus-status"[^>]*>Active, canceled: ends on ${new Date((END + 50 * 86_400) * 1000).toISOString().slice(0, 10)}\.`));
    });

    test("another address's stored subscriptions never show, nor one the row doesn't name", async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p' }));
        await kv.put('bill:subs:b@example.com', JSON.stringify({ sub_p: view({ cancelAtPeriodEnd: true }) }));
        expect(await render('a@example.com')).not.toContain('account-pro-status');
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_old: view({ cancelAtPeriodEnd: true }) }));
        expect(await render('a@example.com')).not.toContain('account-pro-status');
    });

    test('a live subscription offers a plan change for its own part; a past-due or ended one does not', async () => {
        vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('/v1/invoices') ? { data: [], has_more: false } : { data: [] }))));
        await kv.put('pro:cust:a@example.com', 'cus_a');
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view() }));
        let html = await render('a@example.com');
        expect(html).toContain('href="/billing/portal?change=pro"');
        expect(html).not.toContain('account-change-plus');
        // set to end, at the period's end or on a date, or past due: no link (Stripe refuses the flow)
        for (const o of [{ cancelAtPeriodEnd: true }, { cancelAt: END }, { status: 'past_due' }, { pending: true }, { customer: undefined }]) {
            await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p' }));
            await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view(o) }));
            expect(await render('a@example.com'), JSON.stringify(o)).not.toContain('account-change-pro');
        }
        // another Stripe customer's subscription (a second guest checkout): no link
        await kv.put('pro:cust:a@example.com', 'cus_first');
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view({ customer: 'cus_second' }) }));
        expect(await render('a@example.com')).not.toContain('account-change-pro');
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view({ customer: 'cus_first' }) }));
        expect(await render('a@example.com')).toContain('account-change-pro');
        // no stored customer: ownership unknown, no link
        await kv.delete('pro:cust:a@example.com');
        expect(await render('a@example.com')).not.toContain('account-change-pro');
        await kv.put('pro:cust:a@example.com', 'cus_a');
        // Pro and Plus on two subscriptions: neither row offers it
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p', plusExpires: future(200), plusSub: 'sub_l' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view(), sub_l: view({ plan: 'gop_plus_annual' }) }));
        expect(await render('a@example.com')).not.toMatch(/account-change-(pro|plus)/);
        // Plus alone
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'plus', expires: future(200), sub: 'sub_l' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_l: view({ plan: 'gop_plus_annual' }) }));
        html = await render('a@example.com');
        expect(html).not.toContain('account-change-pro');
        expect(html).toContain('href="/billing/portal?change=plus"');
        delete secrets.STRIPE_SECRET_KEY;  // billing closed: no Portal links at all
        expect(await render('a@example.com')).not.toContain('?change=');
    });

    test('an unpaid latest invoice says the payment is being collected, not a renewal date', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view({ pending: true }) }));
        const html = await render('a@example.com');
        expect(html).toContain('Active: the latest payment is still being collected.');
        expect(html).not.toContain('renews on');
    });

    test('a part with no stored status is read from Stripe once, stored, and only if it names this address', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30), sub: 'sub_p', plusExpires: future(60), plusSub: 'sub_x' }));
        const stripeSub = (id: string, email: string) => ({ id, status: 'active', cancel_at_period_end: true, metadata: { gop_email: email },
            latest_invoice: { status: 'paid' }, items: { data: [{ current_period_end: END, price: { lookup_key: 'gop_pro_monthly' } }] } });
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            calls.push(`GET ${url}`);
            const m = String(url).match(/\/v1\/subscriptions\/(sub_\w+)/);
            if (m) return new Response(JSON.stringify(stripeSub(m[1], m[1] === 'sub_p' ? 'a@example.com' : 'b@example.com')));
            throw new Error(`unexpected fetch: ${url}`);
        }));
        const html = await render('a@example.com');
        expect(html).toContain(`Active, canceled: ends on ${endDay}.`);
        expect(html).not.toContain('account-plus-status');  // sub_x names another address: not shown, not stored
        expect(Object.keys(await kv.get('bill:subs:a@example.com', 'json'))).toEqual(['sub_p']);
        calls = [];
        await render('a@example.com');
        expect(calls.filter((c) => c.includes('sub_p'))).toEqual([]);  // stored: not read again
    });

    test('a period end already past says the renewal is in progress, not a past date', async () => {
        await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(2), sub: 'sub_p' }));
        await kv.put('bill:subs:a@example.com', JSON.stringify({ sub_p: view({ periodEnd: Math.floor(Date.now() / 1000) - 60 }) }));
        const html = await render('a@example.com');
        expect(html).toContain('Active: renewal in progress.');
        expect(html).not.toContain('renews on');
        // the Plan row keeps the stored date, not the past period end
        expect(html).toContain(`Pro, through ${new Date(Date.parse(future(2)) - 3 * 86_400_000).toISOString().slice(0, 10)}`);
    });

    test('an unknown ?billing= note, an inherited name included, shows nothing', async () => {
        for (const k of ['constructor', 'toString', '__proto__', 'nope']) {
            const { default: Page } = await import('../src/pages/account.astro');
            const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
            const html = await (await container.renderToResponse(Page, {
                request: new Request(`https://gameonpaper.com/account?billing=${k}`, { headers: { cookie: await cookie('a@example.com') } }),
                locals: { preview: true } as any,
            })).text();
            expect(html).not.toContain('account-note');
        }
    });
});

describe('/billing/success', () => {
    let session: any = null;
    const render = async (email: string | null, id = 'cs_test_abc123', preview = true, next = '') => {
        const { default: Page } = await import('../src/pages/billing/success.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return (await container.renderToResponse(Page, {
            request: new Request(`https://gameonpaper.com/billing/success?session_id=${id}`, { headers: email ? { cookie: [await cookie(email), next && `gop_plus_next=${next}`].filter(Boolean).join('; ') } : {} }),
            locals: { preview } as any,
        })).text();
    };
    beforeEach(() => {
        session = { status: 'complete', payment_status: 'paid', metadata: { gop_email: 'buyer@example.com', gop_plan: 'gop_analyst_monthly' } };
        vi.stubGlobal('fetch', vi.fn(async (url: string) => {
            calls.push(`GET ${url}`);
            if (/\/v1\/checkout\/sessions\/cs_test_abc123$/.test(String(url))) return new Response(JSON.stringify(session));
            return new Response(JSON.stringify({ error: { message: 'No such checkout.session' } }), { status: 404 });
        }));
    });

    test('flags off: not found', async () => {
        await expect(render('buyer@example.com', 'cs_test_abc123', false)).rejects.toThrow('/404');
    });

    test('the signed-in buyer sees the tier their account now has, or a refresh while the webhook lands', async () => {
        let html = await render('buyer@example.com');
        expect(html).toContain('You bought <strong>Analyst, monthly</strong>');
        expect(html).toContain('billing-success-wait');
        await kv.put('pro:ent:buyer@example.com', JSON.stringify({ tier: 'analyst', expires: future(30), sub: 'sub_1' }));
        html = await render('buyer@example.com');
        expect(html).toContain('Your account now has <strong>Analyst</strong>');
        expect(html).toContain('href="/account"');
    });

    test('switched on, a buyer a gated page sent here gets a link back to it; no page remembered or a refused one, no link', async () => {
        await kv.put('pro:ent:buyer@example.com', JSON.stringify({ tier: 'analyst', expires: future(30), sub: 'sub_1' }));
        const at = (next: string) => render('buyer@example.com', undefined, true, next);
        expect(await at(encodeURIComponent('/search/seasons?a=1&b=2'))).toMatch(/<a href="\/search\/seasons\?a=1&(amp;|#38;)?b=2" id="billing-success-back">the page you came from<\/a>/);
        for (const none of ['', encodeURIComponent('//evil.example/'), encodeURIComponent('/account')]) expect(await at(none), none).not.toContain('billing-success-back');
    });

    test('anyone else sees the plan name only, never the address; a signed-out buyer is sent to sign in', async () => {
        let html = await render(null);
        expect(html).toContain('Analyst, monthly');
        expect(html).toContain('billing-success-signin');
        expect(html).not.toContain('buyer@example.com');
        html = await render('other@example.com');
        expect(html).toContain('billing-success-other');
        expect(html).not.toContain('buyer@example.com');
    });

    test('a higher tier already held counts as on; the start link only where its flag is on', async () => {
        await kv.put('pro:ent:buyer@example.com', JSON.stringify({ tier: 'pro', expires: future(30) }));
        const html = await render('buyer@example.com');
        expect(html).toContain('Your account now has <strong>Pro</strong>');
        expect(html).toContain('href="/pro"');
    });

    test('a visitor past the per-IP limit gets no Stripe read, and is asked to refresh, not told the payment failed', async () => {
        memEnv.PRO_LOGIN_RATE = { limit: async ({ key }: { key: string }) => ({ success: !key.startsWith('billing-success:') }) };
        calls = [];
        try {
            const html = await render(null);
            expect(html).toContain('id="billing-success-limited"');
            expect(html).not.toContain('Payment not confirmed yet');
            expect(calls).toEqual([]);
        } finally { delete memEnv.PRO_LOGIN_RATE; }
    });

    test('an unpaid session, an unknown id or a malformed one confirms nothing; a malformed id never reaches Stripe', async () => {
        session.status = 'open';
        expect(await render('buyer@example.com')).toContain('Payment not confirmed yet');
        // completed, but a delayed payment method hasn't paid yet
        session = { ...session, status: 'complete', payment_status: 'unpaid' };
        expect(await render('buyer@example.com')).toContain('Payment not confirmed yet');
        expect(await render('buyer@example.com', 'cs_test_nope')).toContain('Payment not confirmed yet');
        calls = [];
        expect(await render('buyer@example.com', 'cs_test_x%2F..%2Fcustomers')).toContain('Payment not confirmed yet');
        expect(calls).toEqual([]);
    });
});

describe('utils/account', () => {
    test('a stored map keeps the newest views, drops junk, and a fresh read overrides', async () => {
        const { mergeViews, MAX_VIEWS, subscriptionView } = await import('../src/utils/account');
        const many = Object.fromEntries(Array.from({ length: MAX_VIEWS + 5 }, (_, i) => [`sub_${i}`, { status: 'canceled', at: i }]));
        const out = mergeViews({ ...many, junk: { at: 1e15 }, sub_bad: null }, { sub_0: subscriptionView({ status: 'active' }, 1e15) });
        expect(Object.keys(out)).toHaveLength(MAX_VIEWS);
        expect(out.sub_0.status).toBe('active');
        expect(out).not.toHaveProperty('junk');
        expect(out).not.toHaveProperty('sub_1');  // among the oldest
        expect(mergeViews('nonsense', {})).toEqual({});
        // a view from an earlier read never replaces one from a later read
        const later = mergeViews({ sub_a: { status: 'canceled', at: 200 } }, { sub_a: subscriptionView({ status: 'active' }, 100) });
        expect(later.sub_a.status).toBe('canceled');
    });
});
