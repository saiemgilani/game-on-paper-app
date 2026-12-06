/**
 * Stripe billing (lane G5): the signature check, the subscription -> entitlement mapping, and the two routes
 * (/billing/checkout, /billing/webhook) against an in-memory KV and a fake Stripe/Resend/Discord on fetch.
 * Nothing reaches a network.
 */
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const secrets = vi.hoisted(() => ({} as Record<string, string>));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memEnv } from './helpers/memKV';
import { applySubscription, GRACE_MS, subscriptionState, verifyStripeSignature } from '../src/utils/billing';
import { POST as webhook } from '../src/pages/billing/webhook';
import { POST as checkout } from '../src/pages/billing/checkout';

const WHSEC = 'whsec_test_only';
const NOW_S = Math.floor(Date.now() / 1000);
const kv = memEnv.SESSION;
const sign = (body: string, secret = WHSEC, t = NOW_S) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const ent = async (email: string) => kv.get(`pro:ent:${email}`, 'json');

const sub = (o: Partial<{ id: string; status: string; key: string; end: number; email: string | null }> = {}) => ({
    id: o.id ?? 'sub_1', status: o.status ?? 'active', customer: 'cus_1',
    metadata: o.email === null ? {} : { gop_email: o.email ?? 'Buyer@Example.com' },
    items: { data: [{ current_period_end: o.end ?? NOW_S + 30 * 86_400, price: { id: 'price_x', lookup_key: o.key ?? 'gop_plus_annual' } }] },
});

/** A fake Stripe (+ Resend, Discord) on fetch; `subs` answers GET /v1/subscriptions/<id>. */
let calls: { url: string; method: string; body: string; headers: Record<string, string> }[] = [];
let subs: Record<string, any> = {};
let resendDown = false;
beforeEach(() => {
    kv.m.clear();
    calls = [];
    resendDown = false;
    subs = { sub_1: sub() };
    Object.assign(secrets, { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WHSEC, DISCORD_INBOX_WEBHOOK_URL: 'https://discord.com/api/webhooks/123456/abcdefghijklmnopqrstuvwxyz' });
    memEnv.RESEND_API_KEY = 're_test';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = String(url);
        calls.push({ url: u, method: init.method ?? 'GET', body: String(init.body ?? ''), headers: (init.headers ?? {}) as Record<string, string> });
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
        const m = u.match(/api\.stripe\.com\/v1\/subscriptions\/([^?]+)$/);
        if (m) return subs[m[1]] ? json(subs[m[1]]) : json({ error: { message: 'No such subscription' } }, 404);
        if (u.includes('/v1/prices?')) return json({ data: [{ id: 'price_x' }] });
        if (u.includes('/v1/subscriptions?')) return json({ data: [], has_more: false });
        if (u.endsWith('/v1/checkout/sessions')) return json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
        if (u.includes('/expire')) return json({});
        if (u.startsWith('https://api.resend.com/')) return resendDown ? json({ message: 'down' }, 500) : json({ id: 'em_1' });
        if (u.startsWith('https://discord.com/')) return json({ id: 'msg_1' });
        throw new Error(`unexpected fetch: ${u}`);
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of Object.keys(secrets)) delete secrets[k];
});

const deliver = (event: object, opts: { sig?: string; secret?: string } = {}) => {
    const body = JSON.stringify(event);
    return webhook({ request: new Request('https://gameonpaper.com/billing/webhook', {
        method: 'POST', body, headers: { 'stripe-signature': opts.sig ?? sign(body, opts.secret) },
    }) } as any);
};

describe('verifyStripeSignature', () => {
    const body = new TextEncoder().encode('{"id":"evt_1"}');
    const head = sign('{"id":"evt_1"}');
    test('accepts the right secret over the exact bytes', async () => {
        expect(await verifyStripeSignature(body, head, WHSEC, NOW_S)).toBe(true);
    });
    test('refuses a wrong secret, a changed body, a stale timestamp, a missing header', async () => {
        expect(await verifyStripeSignature(body, sign('{"id":"evt_1"}', 'whsec_other'), WHSEC, NOW_S)).toBe(false);
        expect(await verifyStripeSignature(new TextEncoder().encode('{"id":"evt_2"}'), head, WHSEC, NOW_S)).toBe(false);
        expect(await verifyStripeSignature(body, head, WHSEC, NOW_S + 301)).toBe(false);
        expect(await verifyStripeSignature(body, null, WHSEC, NOW_S)).toBe(false);
    });
    test('any one of several v1 signatures may match (a secret being rolled)', async () => {
        const two = `${sign('{"id":"evt_1"}', 'whsec_old')},v1=${head.split('v1=')[1]}`;
        expect(await verifyStripeSignature(body, two, WHSEC, NOW_S)).toBe(true);
    });
});

describe('applySubscription', () => {
    const now = NOW_S * 1000;
    test('active grants the plan tier to the period end plus grace, forward only', () => {
        const s = subscriptionState(sub({ key: 'gop_analyst_monthly' }));
        expect(s.email).toBe('buyer@example.com');
        const r = applySubscription(null, s, now);
        expect(r.changed && r.row).toEqual({ tier: 'analyst', expires: new Date((NOW_S + 30 * 86_400) * 1000 + GRACE_MS).toISOString(), sub: 'sub_1' });
    });
    test('past_due changes nothing; canceled ends only its own part', () => {
        expect(applySubscription(null, subscriptionState(sub({ status: 'past_due' })), now).changed).toBe(false);
        const row = { tier: 'analyst', expires: new Date(now + 9e9).toISOString(), sub: 'sub_pro', plusExpires: new Date(now + 9e9).toISOString(), plusSub: 'sub_1' };
        const r = applySubscription(row, subscriptionState(sub({ status: 'canceled' })), now);
        expect(r.changed && r.row).toEqual({ tier: 'analyst', expires: row.expires, sub: 'sub_pro' });
    });
});

describe('POST /billing/webhook', () => {
    const completed = { id: 'evt_c1', type: 'checkout.session.completed', livemode: false,
        data: { object: { id: 'cs_test_1', mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', metadata: { gop_email: 'buyer@example.com' } } } };

    test('503 until configured; 400 on a bad signature; 413 over the cap', async () => {
        delete secrets.STRIPE_WEBHOOK_SECRET;
        expect((await deliver(completed)).status).toBe(503);
        secrets.STRIPE_WEBHOOK_SECRET = WHSEC;
        expect((await deliver(completed, { secret: 'whsec_wrong' })).status).toBe(400);
        const big = new Request('https://gameonpaper.com/billing/webhook', { method: 'POST', body: 'x'.repeat(300 * 1024), headers: { 'stripe-signature': 't=1,v1=00' } });
        expect((await webhook({ request: big } as any)).status).toBe(413);
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('a completed checkout grants the plan and stores the customer; a redelivery is not applied twice', async () => {
        expect((await deliver(completed)).status).toBe(200);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await kv.get('pro:cust:buyer@example.com')).toBe('cus_1');
        const before = calls.length;
        expect(await (await deliver(completed)).text()).toBe('already applied');
        expect(calls.length).toBe(before);
    });

    test('upgrade, then cancel: re-read state wins, and a cancel ends only that subscription', async () => {
        await deliver(completed);
        subs.sub_1 = sub({ key: 'gop_pro_annual' });
        await deliver({ id: 'evt_u1', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'pro', sub: 'sub_1' });
        expect((await ent('buyer@example.com')).plusExpires).toBeUndefined();
        // a late Plus invoice arrives after the upgrade: the subscription is re-read, so Pro stays
        await deliver({ id: 'evt_i0', type: 'invoice.paid', data: { object: { parent: { subscription_details: { subscription: 'sub_1' } } } } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'pro' });
        subs.sub_1 = sub({ key: 'gop_pro_annual', status: 'canceled' });
        await deliver({ id: 'evt_d1', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } });
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('a subscription without gop_email (a Payment Link) is left to /admin', async () => {
        subs.sub_9 = sub({ id: 'sub_9', email: null });
        const r = await deliver({ id: 'evt_x', type: 'customer.subscription.updated', data: { object: { id: 'sub_9' } } });
        expect(r.status).toBe(200);
        expect(kv.m.size).toBe(1);  // only the event marker
    });

    test('a failed renewal emails the buyer once, keyed by the event, and never raises the tier', async () => {
        await deliver(completed);
        const before = await ent('buyer@example.com');
        subs.sub_1 = sub({ status: 'past_due', end: NOW_S + 400 * 86_400 });
        const failed = { id: 'evt_f1', type: 'invoice.payment_failed', data: { object: {
            billing_reason: 'subscription_cycle', attempt_count: 1, hosted_invoice_url: 'https://invoice.stripe.com/i/x',
            parent: { subscription_details: { subscription: 'sub_1' } } } } };
        expect((await deliver(failed)).status).toBe(200);
        const mails = calls.filter((c) => c.url.startsWith('https://api.resend.com/'));
        expect(mails).toHaveLength(1);
        expect(mails[0].headers['Idempotency-Key']).toBe('stripe-evt_f1');
        expect(JSON.parse(mails[0].body).text).toContain('https://invoice.stripe.com/i/x');
        expect(JSON.parse(mails[0].body).text).toContain(before.expires.slice(0, 10));
        await deliver({ id: 'evt_u2', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        expect(await ent('buyer@example.com')).toEqual(before);
    });

    test("the first payment's failure sends no email (Checkout shows it); an unsent email asks Stripe to retry", async () => {
        const first = { id: 'evt_f0', type: 'invoice.payment_failed', data: { object: { billing_reason: 'subscription_create', parent: { subscription_details: { subscription: 'sub_1' } } } } };
        expect((await deliver(first)).status).toBe(200);
        subs.sub_1 = sub({ status: 'past_due' });
        resendDown = true;
        const r = await deliver({ ...first, id: 'evt_f2', data: { object: { ...first.data.object, billing_reason: 'subscription_cycle' } } });
        expect(r.status).toBe(503);
        expect(await kv.get('bill:evt:evt_f2')).toBeNull();
        resendDown = false;
        expect((await deliver({ ...first, id: 'evt_f2', data: { object: { ...first.data.object, billing_reason: 'subscription_cycle' } } })).status).toBe(200);
    });

    test('refunds and disputes post to Discord with the email masked; a Stripe outage answers 503', async () => {
        await deliver({ id: 'evt_r1', type: 'charge.refunded', livemode: false, data: { object: {
            id: 'ch_1', amount: 4000, amount_refunded: 4000, currency: 'usd', refunded: true, payment_intent: 'pi_1', customer: 'cus_1',
            billing_details: { email: 'buyer@example.com' } } } });
        const post = calls.find((c) => c.url.startsWith('https://discord.com/'))!;
        expect(JSON.parse(post.body).thread_name).toBe('Refund 40.00 USD (full)');
        expect(post.body).toContain('b***@example.com');
        expect(post.body).toContain('dashboard.stripe.com/test/payments/pi_1');
        expect(post.body).not.toContain('buyer@');
        subs = {};
        vi.mocked(fetch).mockImplementationOnce(async () => { throw new TypeError('network down'); });
        expect((await deliver({ id: 'evt_u9', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } })).status).toBe(503);
    });
});

describe('POST /billing/checkout', () => {
    const buy = (fields: Record<string, string>, preview = true, headers: Record<string, string> = {}) => checkout({
        request: new Request('https://gameonpaper.com/billing/checkout', {
            method: 'POST', body: new URLSearchParams(fields).toString(),
            headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://gameonpaper.com', ...headers },
        }),
        locals: { preview },
    } as any);

    test('a plan whose flag is off here does not exist; a cross-origin post is refused', async () => {
        expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com' }, false)).status).toBe(404);
        expect((await buy({ plan: 'nope', email: 'a@example.com' })).status).toBe(404);
        expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com' }, true, { origin: 'https://evil.example' })).status).toBe(403);
    });

    test('creates a subscription Checkout for the emailed buyer, with tax, and sends them to Stripe', async () => {
        const r = await buy({ plan: 'gop_plus_annual', email: ' A@Example.com ' });
        expect(r.status).toBe(303);
        expect(r.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
        const made = new URLSearchParams(calls.find((c) => c.url.endsWith('/v1/checkout/sessions'))!.body);
        expect(Object.fromEntries(made)).toMatchObject({
            mode: 'subscription', 'line_items[0][price]': 'price_x', customer_email: 'a@example.com',
            'metadata[gop_email]': 'a@example.com', 'subscription_data[metadata][gop_email]': 'a@example.com',
            'subscription_data[metadata][gop_plan]': 'gop_plus_annual', 'automatic_tax[enabled]': 'true',
            success_url: 'https://gameonpaper.com/pro/login?billing=success',
        });
        expect(made.get('client_reference_id')).toMatch(/^[0-9a-f]{32}$/);
        expect(await kv.get('bill:open:a@example.com', 'json')).toEqual(['cs_test_1']);
    });

    test('a second attempt expires the first; a live subscription goes to manage it; Plus on a Pro holder is included', async () => {
        await buy({ plan: 'gop_plus_annual', email: 'a@example.com' });
        await buy({ plan: 'gop_plus_monthly', email: 'a@example.com' });
        expect(calls.some((c) => c.url.includes('/checkout/sessions/cs_test_1/expire'))).toBe(true);

        await kv.put('pro:cust:b@example.com', 'cus_b');
        vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ data: [{ status: 'active' }], has_more: false })));
        expect((await buy({ plan: 'gop_plus_annual', email: 'b@example.com' })).headers.get('location')).toBe('/pricing?billing=subscribed#plus');

        await kv.put('pro:ent:c@example.com', JSON.stringify({ tier: 'pro', expires: new Date(Date.now() + 9e9).toISOString() }));
        expect((await buy({ plan: 'gop_plus_annual', email: 'c@example.com' })).headers.get('location')).toBe('/pricing?billing=included#plus');
    });

    test('unconfigured or no email: back to the card with a reason', async () => {
        expect((await buy({ plan: 'gop_pro_monthly' })).headers.get('location')).toBe('/pricing?billing=email#pricing-card');
        delete secrets.STRIPE_SECRET_KEY;
        expect((await buy({ plan: 'gop_pro_monthly', email: 'a@example.com' })).headers.get('location')).toBe('/pricing?billing=unavailable#pricing-card');
    });
});
