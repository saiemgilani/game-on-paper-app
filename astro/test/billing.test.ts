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

import { withEntitlementWrites } from '../src/resources/entitlementWrites';
import { memEnv, SESSION as kv } from './helpers/memKV';
import { addHold, applySubscription, closeDispute, GRACE_MS, liftRefunds, parseHold, periodOver, subscriptionState, verifyStripeSignature } from '../src/utils/billing';
import { TERMS_VERSION } from '../src/utils/legalPages';
import { applyEvent, POST as webhook } from '../src/pages/billing/webhook';
import { queues } from './helpers/queues';
import { STRIPE_PRICES } from './helpers/stripePrices';
import { POST as checkout } from '../src/pages/billing/checkout';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';

const WHSEC = 'whsec_test_only';
const NOW_S = Math.floor(Date.now() / 1000);
const sign = (body: string, secret = WHSEC, t = NOW_S) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
const ent = async (email: string) => kv.get(`pro:ent:${email}`, 'json');

const sub = (o: Partial<{ id: string; status: string; key: string; end: number; start: number; email: string | null; invoice: string }> = {}) => ({
    id: o.id ?? 'sub_1', status: o.status ?? 'active', customer: 'cus_1',
    metadata: o.email === null ? {} : { gop_email: o.email ?? 'Buyer@Example.com' },
    latest_invoice: { id: 'in_1', status: o.invoice ?? 'paid' },
    items: { data: [{ current_period_start: o.start ?? NOW_S - 86_400, current_period_end: o.end ?? NOW_S + 30 * 86_400,
        price: { id: 'price_x', lookup_key: o.key ?? 'gop_plus_annual' } }] },
});

/** A subscription invoice as invoice_payments expands it: paid `created`, its line's service period ending `end`. */
const invoice = (o: Partial<{ id: string; sub: string; end: number; created: number; paid: number; reason: string }> = {}) => ({
    id: o.id ?? 'in_1', object: 'invoice', status: 'paid', created: o.created ?? NOW_S - 86_400, amount_paid: o.paid ?? 4000,
    billing_reason: o.reason ?? 'subscription_create',
    parent: { type: 'subscription_details', subscription_details: { subscription: o.sub ?? 'sub_1' } },
    lines: { data: [{ period: { start: NOW_S - 86_400, end: o.end ?? NOW_S + 30 * 86_400 } }] },
});

/** A fake Stripe (+ Resend, Discord) on fetch; `subs` answers GET /v1/subscriptions/<id>, `payments` (PaymentIntent
 * id -> invoice) GET /v1/invoice_payments. */
let payments: Record<string, any> = {};
let calls: { url: string; method: string; body: string; headers: Record<string, string> }[] = [];
let subs: Record<string, any> = {};
let resendDown = false;
let sessionStatus = 'open';
let stripeStatus = 0;  // non-zero: every Stripe call answers this
let discordStatus = 200;
let siteverify: Record<string, unknown> = {};
beforeEach(() => {
    kv.m.clear(); memEnv.PRO_BUCKET.m.clear();
    calls = [];
    resendDown = false;
    sessionStatus = 'open';
    stripeStatus = 0;
    discordStatus = 200;
    siteverify = { success: true, action: 'checkout', hostname: 'gameonpaper.com' };
    subs = { sub_1: sub() };
    payments = { pi_1: invoice() };
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: WHSEC, DISCORD_BILLING_WEBHOOK_URL: 'https://discord.com/api/webhooks/123456/abcdefghijklmnopqrstuvwxyz', DISCORD_INBOX_WEBHOOK_URL: 'https://discord.com/api/webhooks/777777/inboxinboxinboxinboxinbox' });
    memEnv.RESEND_API_KEY = 're_test';
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
        const u = String(url);
        calls.push({ url: u, method: init.method ?? 'GET', body: String(init.body ?? ''), headers: (init.headers ?? {}) as Record<string, string> });
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
        if (stripeStatus && u.startsWith('https://api.stripe.com/')) return json({ error: { message: 'refused' } }, stripeStatus);
        if (u.includes('/v1/invoice_payments?')) {
            const q = new URL(u).searchParams;
            if (q.get('payment[type]') !== 'payment_intent' || q.get('expand[]') !== 'data.invoice') throw new Error(`bad invoice_payments query: ${u}`);
            const inv = payments[q.get('payment[payment_intent]') ?? ''];
            return json({ object: 'list', data: inv ? [{ id: 'inpay_1', object: 'invoice_payment', invoice: inv }] : [], has_more: false });
        }
        if (u.includes('/v1/subscriptions/search?')) {
            const email = decodeURIComponent(new URL(u).searchParams.get('query') ?? '').match(/:'(.*)'$/)?.[1];
            return json({ data: Object.values(subs).filter((x: any) => x.metadata?.gop_email?.toLowerCase() === email) });
        }
        const m = u.match(/api\.stripe\.com\/v1\/subscriptions\/([^?/]+)(?:\?expand%5B%5D=latest_invoice)?$/);
        if (m) return subs[m[1]] ? json(subs[m[1]]) : json({ error: { message: 'No such subscription' } }, 404);
        if (u.includes('/v1/prices?')) return json({ data: [{ ...STRIPE_PRICES[new URL(u).searchParams.get('lookup_keys[]') ?? ''], id: 'price_x' }] });
        if (u.includes('/v1/subscriptions?')) return json({ data: [], has_more: false });
        if (u.endsWith('/v1/checkout/sessions')) return json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
        if (u.includes('/expire')) return json({});
        if (/\/v1\/checkout\/sessions\/cs_[^/]+$/.test(u)) return sessionStatus === 'error' ? json({ error: { message: 'down' } }, 500) : json({ status: sessionStatus });
        if (u.startsWith('https://api.resend.com/')) return resendDown ? json({ message: 'down' }, 500) : json({ id: 'em_1' });
        if (u.startsWith('https://discord.com/')) return json({ id: 'msg_1' }, discordStatus);
        if (u.startsWith('https://challenges.cloudflare.com/')) return json(siteverify);
        throw new Error(`unexpected fetch: ${u}`);
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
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
    test('a subscription left on the price Checkout sold, after its lookup key moved, keeps the recorded plan', async () => {
        const { subscriptionView } = await import('../src/utils/account');
        const keyless = (plan: string, sold: string | null, on = 'price_x') => {
            const s = sub();
            s.items.data[0].price = { id: on, lookup_key: null as unknown as string };
            Object.assign(s.metadata, { gop_plan: plan }, sold ? { gop_price: sold } : {});
            return s;
        };
        // still on the price it was sold: the recorded plan grants, to the period end plus grace
        const moved = keyless('gop_analyst_monthly', 'price_x');
        expect(subscriptionState(moved).plan).toMatchObject({ key: 'gop_analyst_monthly', tier: 'analyst' });
        const applied = applySubscription(null, subscriptionState(moved), now);
        if (!('row' in applied)) throw new Error('Expected subscription row');
        expect(applied.row)
            .toEqual({ tier: 'analyst', expires: new Date((NOW_S + 30 * 86_400) * 1000 + GRACE_MS).toISOString(), sub: 'sub_1' });
        expect(subscriptionView(moved).plan).toBe('gop_analyst_monthly');
        // switched in the Portal to another keyless price (Pro onto an old Plus price): the stale metadata grants nothing
        const switched = keyless('gop_analyst_monthly', 'price_x', 'price_old_plus');
        expect(subscriptionState(switched).plan).toBeNull();
        expect(subscriptionView(switched).plan).toBeNull();
        // sold before gop_price was recorded: no fallback
        expect(subscriptionState(keyless('gop_plus_annual', null)).plan).toBeNull();
        // the price's own key wins over stale metadata
        const keyed = sub({ key: 'gop_plus_annual' });
        Object.assign(keyed.metadata, { gop_plan: 'gop_analyst_monthly', gop_price: 'price_x' });
        expect(subscriptionState(keyed).plan?.key).toBe('gop_plus_annual');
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

    test('a checkout without a subscription cannot restore customer data', async () => {
        const event = { ...completed, data: { object: { ...completed.data.object, subscription: null } } };
        expect((await deliver(event)).status).toBe(200);
        expect(await kv.get('pro:cust:buyer@example.com')).toBeNull();
    });

    test('a busy subscription sync leaves the open checkout visible to deletion', async () => {
        await kv.put('bill:open:buyer@example.com', JSON.stringify(['cs_test_1']));
        subs = { sub_1: sub({ email: 'buyer@example.com' }) };
        await withEntitlementWrites(['buyer@example.com'], async () => {
            expect((await deliver(completed)).status).toBe(503);
        });
        expect(await kv.get('bill:open:buyer@example.com', 'json')).toEqual(['cs_test_1']);
    });

    test('503 until configured; 400 on a bad signature; 413 over the cap', async () => {
        delete secrets.STRIPE_WEBHOOK_SECRET;
        expect((await deliver(completed)).status).toBe(503);
        secrets.STRIPE_WEBHOOK_SECRET = WHSEC;
        expect((await deliver(completed, { secret: 'whsec_wrong' })).status).toBe(400);
        const big = new Request('https://gameonpaper.com/billing/webhook', { method: 'POST', body: 'x'.repeat(300 * 1024), headers: { 'stripe-signature': 't=1,v1=00' } });
        expect((await webhook({ request: big } as any)).status).toBe(413);
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test("a checkout whose subscription names another address by now stores the customer there, or nowhere after a deletion", async () => {
        for (const [i, email] of [null, 'Moved@Example.com'].entries()) {
            kv.m.clear(); memEnv.PRO_BUCKET.m.clear();
            subs = { sub_1: sub({ email }) };
            expect((await deliver({ ...completed, id: `evt_gone${i}` })).status).toBe(200);
            expect(await kv.get('pro:cust:buyer@example.com'), String(email)).toBeNull();
            expect(await ent('buyer@example.com')).toBeNull();
            expect(await kv.get('pro:cust:moved@example.com')).toBe(email ? 'cus_1' : null);
        }
    });

    test('a move between the Stripe lookup and the guarded read retries without restoring the old owner', async () => {
        const base = fetch;
        let calls = 0;
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
            if (String(url).includes('/v1/subscriptions/sub_1?') && ++calls === 2) subs.sub_1 = sub({ email: 'moved@example.com' });
            return base(url, init);
        }));
        const event = { id: 'evt_moved', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } };
        expect((await deliver(event)).status).toBe(503);
        expect(await ent('buyer@example.com')).toBeNull();
        expect((await deliver(event)).status).toBe(200);
        expect(await ent('moved@example.com')).toMatchObject({ sub: 'sub_1' });
    });

    test('a completed checkout grants the plan and stores the customer; a redelivery is not applied twice', async () => {
        expect((await deliver(completed)).status).toBe(200);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await kv.get('pro:cust:buyer@example.com')).toBe('cus_1');
        const before = calls.length;
        expect(await (await deliver(completed)).text()).toBe('already applied');
        expect(calls.length).toBe(before);
    });

    describe("with 'queue-webhooks' on", () => {
        afterEach(() => { queues.off(); });
        /** every row the event left, but for the record of the event itself and the time of writing */
        const kept = () => [...kv.m].filter(([k]) => !k.startsWith('bill:evt:')).map(([k, v]) => [k, v.v.replace(/"at":\d+/, '')]);
        test('a checked event is only queued; applied from the queue it does what the route does, once', async () => {
            await deliver(completed);
            const without = kept();
            expect(without.length).toBeGreaterThan(1);
            kv.m.clear(); memEnv.PRO_BUCKET.m.clear(); calls = [];
            const sent = queues.on('webhook');
            const res = await deliver(completed);
            expect([res.status, await res.text(), kv.m.size, calls.length]).toEqual([200, 'queued', 0, 0]);
            // delivered twice, as Queues may
            expect(await applyEvent(sent[0].body)).toBe('ok');
            const before = calls.length;
            expect(await applyEvent(sent[0].body)).toBe('already applied');
            expect(calls.length).toBe(before);
            expect(kept()).toEqual(without);
        });
        test('only what the handlers read is queued: no name, postal address, phone or card, and a charge\'s email masked', async () => {
            const sent = queues.on('webhook');
            const person = { name: 'Pat Buyer', phone: '+15550100', address: { line1: '1 Main St', postal_code: '30303' } };
            await deliver({ ...completed, data: { object: { ...completed.data.object, customer: { id: 'cus_1', ...person }, customer_details: { ...person, email: 'buyer@example.com' }, shipping: person } } });
            await deliver({ id: 'evt_f1', type: 'invoice.payment_failed', data: { object: { id: 'in_1', object: 'invoice', customer_name: person.name, customer_phone: person.phone,
                customer_address: person.address, customer_email: 'buyer@example.com', parent: { subscription_details: { subscription: { id: 'sub_1', ...person }, metadata: person } } } } });
            await deliver({ id: 'evt_r1', type: 'charge.refunded', data: { object: { id: 'ch_1', object: 'charge', billing_details: { ...person, email: 'buyer@example.com' }, receipt_email: 'buyer@example.com',
                payment_method_details: { card: { last4: '4242' } }, shipping: person } } });
            expect(sent).toHaveLength(3);
            const text = JSON.stringify(sent);
            for (const secret of ['Pat', '5550100', 'Main St', '30303', '4242']) expect(text, secret).not.toContain(secret);
            // a checkout's own address is what the plan is granted to
            const [checkout, invoice, charge] = sent.map((m) => (m.body as { object: unknown }).object);
            expect(checkout).toMatchObject({ customer: { id: 'cus_1' }, metadata: { gop_email: 'buyer@example.com' } });
            expect(JSON.stringify([invoice, charge])).not.toContain('buyer@');
            expect(charge).toMatchObject({ receipt_email: 'b***@example.com' });
            expect(invoice).toMatchObject({ parent: { subscription_details: { subscription: { id: 'sub_1' } } } });
        });
        test('the details an email or an alert prints are queued', async () => {
            const sent = queues.on('webhook');
            const kept = async (object: Record<string, unknown>) => {
                await deliver({ id: `evt_${object.id}`, type: 'any', data: { object } });
                return JSON.parse(JSON.stringify((sent.at(-1)!.body as { object: unknown }).object));
            };
            for (const o of [
                { id: 'cs_1', metadata: { gop_email: 'buyer@example.com', gop_plan: 'gop_plus_annual' } },
                { id: 'in_1', billing_reason: 'subscription_create', attempt_count: 2, hosted_invoice_url: 'https://invoice.stripe.com/i/1' },
                { id: 'dp_1', amount: 4000, currency: 'eur', reason: 'fraudulent', evidence_details: { due_by: NOW_S } },
            ]) expect(await kept(o)).toMatchObject(o);
        });
        test('an event Stripe did not sign is refused before the queue', async () => {
            const sent = queues.on('webhook');
            expect((await deliver(completed, { secret: 'whsec_wrong' })).status).toBe(400);
            expect(sent).toEqual([]);
        });
        test('KV down: Stripe is told to try again and the log says why, with or without the queue', async () => {
            const log = vi.spyOn(console, 'error').mockImplementation(() => {});
            vi.spyOn(kv, 'get').mockRejectedValue(new Error('KV down'));
            expect((await deliver(completed)).status).toBe(500);
            expect(log.mock.calls.flat().join()).toContain('evt_c1 not applied: Error: KV down');
            const sent = queues.on('webhook');
            expect((await deliver(completed)).status).toBe(200);
            await expect(applyEvent(sent[0].body)).rejects.toThrow('KV down');
        });
        test('a queue that takes nothing leaves the event to the route', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            queues.on('webhook', undefined, false);
            expect(await (await deliver(completed)).text()).toBe('ok');
            expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus' });
        });
        test('from the queue a Stripe outage is worth another try, and an object Stripe does not have is not', async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const sent = queues.on('webhook');
            await deliver(completed);
            stripeStatus = 500;
            await expect(applyEvent(sent[0].body)).rejects.toThrow('500');
            expect(await kv.get('bill:evt:evt_c1')).toBeNull(); // not marked, so the next try applies it
            stripeStatus = 0; subs = {};
            expect(await applyEvent(sent[0].body)).toBe('not applied');
            expect(await kv.get('bill:evt:evt_c1')).toContain('No such subscription');
        });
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

    test('each sync stores what /account shows: status, period end, and a scheduled cancel', async () => {
        await deliver(completed);
        const end = subs.sub_1.items.data[0].current_period_end;
        expect(await kv.get('bill:subs:buyer@example.com', 'json')).toMatchObject({
            sub_1: { status: 'active', plan: 'gop_plus_annual', periodEnd: end, cancelAtPeriodEnd: false, cancelAt: null } });
        // canceled in the Portal: still active, ends at the period end; access is unchanged
        subs.sub_1 = { ...sub(), cancel_at_period_end: true, cancel_at: end };
        const before = await ent('buyer@example.com');
        await deliver({ id: 'evt_cx', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        expect(await kv.get('bill:subs:buyer@example.com', 'json')).toMatchObject({ sub_1: { status: 'active', cancelAtPeriodEnd: true, cancelAt: end } });
        expect(await ent('buyer@example.com')).toEqual(before);
        // resumed
        subs.sub_1 = sub();
        await deliver({ id: 'evt_rs', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        expect(await kv.get('bill:subs:buyer@example.com', 'json')).toMatchObject({ sub_1: { cancelAtPeriodEnd: false, cancelAt: null } });
    });

    test('a failed status write after the grant answers 5xx and is not marked, so Stripe sends it again', async () => {
        const put = kv.put.bind(kv);
        const spy = vi.spyOn(kv, 'put').mockImplementation(async (k, ...rest) => {
            if (k.startsWith('bill:subs:')) throw new Error('KV down');
            return put(k, ...rest);
        });
        expect((await deliver(completed)).status).toBe(503);  // KV refused (a 429 in a burst): Stripe sends it again
        expect(await kv.get('bill:evt:evt_c1')).toBeNull();
        spy.mockRestore();
        expect((await deliver(completed)).status).toBe(200);
        expect(await kv.get('bill:subs:buyer@example.com', 'json')).toHaveProperty('sub_1');
    });

    test('an open latest invoice stores pending; a void one does not', async () => {
        subs.sub_1 = sub({ invoice: 'open' });
        await deliver(completed);
        expect(await kv.get('bill:subs:buyer@example.com', 'json')).toMatchObject({ sub_1: { pending: true } });
        subs.sub_1 = sub({ invoice: 'void' });
        await deliver({ id: 'evt_v1', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        expect((await kv.get('bill:subs:buyer@example.com', 'json') as any).sub_1.pending).toBeUndefined();
    });

    test("a subscription the search returns that names another address isn't stored under this one", async () => {
        subs.sub_9 = sub({ id: 'sub_9', email: 'other@example.com' });
        const base = fetch;
        vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => (String(url).includes('/v1/subscriptions/search?')
            ? new Response(JSON.stringify({ data: [subs.sub_1, subs.sub_9] }), { headers: { 'content-type': 'application/json' } })
            : base(url, init))));
        await deliver(completed);
        const views = await kv.get('bill:subs:buyer@example.com', 'json') as any;
        expect(views).toHaveProperty('sub_1');
        expect(views).not.toHaveProperty('sub_9');
    });

    test('a sync whose reads began before a stored view keeps that newer view', async () => {
        const t0 = Date.now();
        // stored by a sync that read at t0 + 5 s, while this one's Stripe reads run past it
        await kv.put('bill:subs:buyer@example.com', JSON.stringify({ sub_1: { status: 'past_due', plan: null, periodEnd: null, cancelAtPeriodEnd: false, cancelAt: null, at: t0 + 5000 } }));
        vi.useFakeTimers({ toFake: ['Date'], now: t0 });
        try {
            const base = fetch;
            vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
                if (String(url).startsWith('https://api.stripe.com/')) vi.setSystemTime(t0 + 10_000);
                return base(url, init);
            }));
            await deliver(completed);
        } finally { vi.useRealTimers(); }
        expect(await kv.get('bill:subs:buyer@example.com', 'json')).toMatchObject({ sub_1: { status: 'past_due', at: t0 + 5000 } });
    });

    test('events that change nothing /account shows write nothing (KV takes one write per key per second)', async () => {
        await deliver(completed);
        const spy = vi.spyOn(kv, 'put');
        await deliver({ id: 'evt_s2', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        await deliver({ id: 'evt_i2', type: 'invoice.paid', data: { object: { parent: { subscription_details: { subscription: 'sub_1' } } } } });
        expect(spy.mock.calls.filter(([k]) => String(k).startsWith('bill:subs:'))).toEqual([]);
    });

    test('a malformed signature header, or a declared length over the cap, is refused before anything is read', async () => {
        for (const sig of ['', 't=abc,v1=zz', `t=${NOW_S}`, `v1=${'0'.repeat(64)}`, `t=${NOW_S},v1=${'g'.repeat(64)}`]) {
            expect((await deliver(completed, { sig })).status).toBe(400);
        }
        const declared = new Request('https://gameonpaper.com/billing/webhook', { method: 'POST', body: '{}', headers: { 'content-length': String(300 * 1024), 'stripe-signature': sign('{}') } });
        expect((await webhook({ request: declared } as any)).status).toBe(413);
        expect(calls).toEqual([]);
    });

    test('an event that changes nothing writes nothing (a stale read never overwrites an /admin save)', async () => {
        const hand = JSON.stringify({ tier: 'program', expires: new Date(Date.now() + 9e9).toISOString(), team: 'State' });
        await kv.put('pro:ent:buyer@example.com', hand);
        const stored = kv.m.get('pro:ent:buyer@example.com');
        subs.sub_1 = sub({ status: 'past_due' });
        expect((await deliver({ id: 'evt_p1', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } })).status).toBe(200);
        expect(kv.m.get('pro:ent:buyer@example.com')).toBe(stored);
    });

    test('a signed malformed envelope is rejected before a subscription read or event marker', async () => {
        for (const bad of [
            { id: '', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } },
            { id: '   ', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } },
            { id: 'evt_invalid', type: '' },
            { id: 'evt_invalid', type: 123 },
            { id: 123, type: 'customer.subscription.updated' },
            { id: 'evt_invalid' },
        ]) {
            expect((await deliver(bad)).status).toBe(400);
        }
        expect(calls).toEqual([]);
        expect(await kv.get('bill:evt:evt_invalid')).toBeNull();
    });

    test.each(['created', 'updated', 'deleted'])('a signed subscription %s event needs an object ID before any KV or Stripe read', async kind => {
        const event = { id: 'evt_invalid_sub', type: `customer.subscription.${kind}` };
        const get = vi.spyOn(kv, 'get');
        try {
            for (const data of [undefined, null, {}, { object: [] }, { object: {} }, { object: { id: null } },
                { object: { id: 42 } }, { object: { id: '' } }, { object: { id: '  ' } }]) {
                expect((await deliver({ ...event, data })).status).toBe(400);
            }
            expect(get).not.toHaveBeenCalled();
        } finally {
            get.mockRestore();
        }
        expect(calls).toEqual([]);
        expect(await kv.get('bill:evt:evt_invalid_sub')).toBeNull();
        // No marker was written, so a valid redelivery can still apply.
        expect(await (await deliver({ ...event, data: { object: { id: 'sub_1' } } })).text()).toBe('ok');
        // Stripe's current subscription is active even when an older deletion is delivered late.
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
    });

    test('unhandled subscription event types retain normal acknowledgement and duplicate handling', async () => {
        const event = { id: 'evt_ignored', type: 'customer.subscription.trial_will_end' };
        expect(await (await deliver(event)).text()).toBe('ok');
        expect(await (await deliver(event)).text()).toBe('already applied');
        expect(calls).toEqual([]);
    });

    test("Stripe's own final 4xx is marked and answered 200; a code error asks for a retry", async () => {
        const r = await deliver({ id: 'evt_404', type: 'customer.subscription.updated', data: { object: { id: 'sub_gone' } } });
        expect(r.status).toBe(200);
        expect(await kv.get('bill:evt:evt_404')).toContain('404');
        expect((await deliver({ id: 'evt_bad', type: 'invoice.payment_failed', data: null })).status).toBe(500);
        expect(await kv.get('bill:evt:evt_bad')).toBeNull();
    });

    // ACC-2026-0176 (owner 2026-12-15): billing alerts carry customer ids and dashboard links, so they go to the private
    // ops webhook only, never the #gop-inbox feedback forum: unset or malformed, nothing is posted and the event still lands
    test('a billing alert goes to the ops webhook only; unset or malformed, nothing is posted', async () => {
        const OPS = secrets.DISCORD_BILLING_WEBHOOK_URL;
        subs.sub_old = sub({ id: 'sub_old', end: NOW_S + 300 * 86_400 });
        await deliver({ id: 'evt_s1', type: 'customer.subscription.created', data: { object: { id: 'sub_1' } } });
        expect((await deliver(completed)).status).toBe(200);
        const posts = calls.filter((c) => c.url.startsWith('https://discord.com/'));
        expect(posts.length).toBeGreaterThan(0);
        expect(posts.every((c) => c.url.startsWith(`${OPS}?`))).toBe(true);
        for (const bad of [undefined, 'https://example.com/not-a-webhook']) {
            if (bad === undefined) delete secrets.DISCORD_BILLING_WEBHOOK_URL; else secrets.DISCORD_BILLING_WEBHOOK_URL = bad;
            kv.m.clear(); memEnv.PRO_BUCKET.m.clear(); calls = [];
            await deliver({ id: 'evt_s2', type: 'customer.subscription.created', data: { object: { id: 'sub_1' } } });
            expect((await deliver({ ...completed, id: `evt_c3${bad ? 'b' : 'u'}` })).status).toBe(200);
            expect(calls.some((c) => c.url.startsWith('https://discord.com/'))).toBe(false);
        }
    });

    test('a buyer who already held a plan and paid again is flagged to Discord, whatever order the events arrive in', async () => {
        subs.sub_old = sub({ id: 'sub_old', end: NOW_S + 300 * 86_400 });
        // the new subscription's own event lands first and takes the row over
        await deliver({ id: 'evt_s1', type: 'customer.subscription.created', data: { object: { id: 'sub_1' } } });
        expect((await deliver(completed)).status).toBe(200);
        const post = calls.find((c) => c.url.startsWith('https://discord.com/'))!;
        expect(JSON.parse(post.body).thread_name).toBe('Possible double subscription');
        expect(post.body).toContain('sub_old');
        expect(post.body).not.toContain('buyer@');
        // a first purchase posts nothing
        kv.m.clear(); memEnv.PRO_BUCKET.m.clear(); calls = []; delete subs.sub_old;
        await deliver({ ...completed, id: 'evt_c2' });
        expect(calls.some((c) => c.url.startsWith('https://discord.com/'))).toBe(false);
    });

    test("cancelling one subscription never ends access another live one pays for", async () => {
        // the newer one pays further, so it owns the part when it is cancelled
        subs.sub_old = sub({ id: 'sub_old' });
        subs.sub_1 = sub({ end: NOW_S + 300 * 86_400 });
        await deliver(completed);
        expect(await ent('buyer@example.com')).toMatchObject({ sub: 'sub_1' });
        subs.sub_1 = sub({ status: 'canceled' });
        await deliver({ id: 'evt_d2', type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_old' });
    });

    test('a lower tier on another subscription never replaces a live higher one', async () => {
        subs.sub_pro = sub({ id: 'sub_pro', key: 'gop_pro_annual', end: NOW_S + 300 * 86_400 });
        subs.sub_1 = sub({ key: 'gop_analyst_monthly' });
        await deliver(completed);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'pro', sub: 'sub_pro' });
        subs.sub_pro = sub({ id: 'sub_pro', key: 'gop_pro_annual', status: 'canceled' });
        await deliver({ id: 'evt_d3', type: 'customer.subscription.deleted', data: { object: { id: 'sub_pro' } } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'analyst', sub: 'sub_1' });
    });

    test('every ended status ends the part; an earlier period end never shortens a later one', async () => {
        for (const status of ['unpaid', 'paused', 'incomplete_expired']) {
            kv.m.clear(); memEnv.PRO_BUCKET.m.clear();
            subs.sub_1 = sub();
            await deliver({ ...completed, id: `evt_c_${status}` });
            subs.sub_1 = sub({ status });
            await deliver({ id: `evt_${status}`, type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
            expect(await ent('buyer@example.com'), status).toBeNull();
        }
        kv.m.clear(); memEnv.PRO_BUCKET.m.clear();
        subs.sub_1 = sub({ end: NOW_S + 300 * 86_400 });
        await deliver({ ...completed, id: 'evt_c9' });
        const later = (await ent('buyer@example.com')).expires;
        subs.sub_1 = sub({ end: NOW_S + 30 * 86_400 });
        await deliver({ id: 'evt_u5', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
        expect((await ent('buyer@example.com')).expires).toBe(later);
    });

    test('a refused key (401/403) is retried, never marked; a deleted Discord webhook is not retried', async () => {
        stripeStatus = 403;
        expect((await deliver(completed)).status).toBe(503);
        expect(await kv.get('bill:evt:evt_c1')).toBeNull();
        stripeStatus = 0;
        discordStatus = 404;
        const r = await deliver({ id: 'evt_dp', type: 'charge.dispute.created', livemode: true, data: { object: { id: 'dp_1', amount: 500, currency: 'usd', reason: 'fraudulent' } } });
        expect(r.status).toBe(200);
        discordStatus = 500;
        expect((await deliver({ id: 'evt_dp2', type: 'charge.dispute.created', data: { object: { id: 'dp_2' } } })).status).toBe(503);
    });

    test('a subscription without gop_email (a Payment Link) is left to /admin', async () => {
        subs.sub_9 = sub({ id: 'sub_9', email: null });
        const r = await deliver({ id: 'evt_x', type: 'customer.subscription.updated', data: { object: { id: 'sub_9' } } });
        expect(r.status).toBe(200);
        expect(kv.m.size).toBe(1);  // only the event marker
    });

    test('a renewal whose invoice is not paid yet never extends access past the period it replaces', async () => {
        await deliver(completed);
        const before = await ent('buyer@example.com');
        // Stripe rolls the period forward while the subscription still reads active; the invoice is open (unpaid)
        subs.sub_1 = sub({ start: NOW_S + 30 * 86_400, end: NOW_S + 60 * 86_400, invoice: 'open' });
        expect((await deliver({ id: 'evt_roll', type: 'customer.subscription.updated', data: { object: { id: 'sub_1', object: 'subscription', customer: 'cus_1' } } })).status).toBe(200);
        expect(await kv.get('bill:evt:evt_roll')).not.toBeNull();  // handled and marked, not failed
        // the marker names its customer and subscription, which is how /admin's Customers tab finds one customer's events
        expect((await kv.getWithMetadata('bill:evt:evt_roll')).metadata).toMatchObject({ c: 'cus_1', s: 'sub_1' });
        expect(await ent('buyer@example.com')).toEqual(before);
        // paid: the new period is granted
        subs.sub_1 = sub({ start: NOW_S + 30 * 86_400, end: NOW_S + 60 * 86_400 });
        await deliver({ id: 'evt_paid2', type: 'invoice.paid', data: { object: { parent: { subscription_details: { subscription: 'sub_1' } } } } });
        expect((await ent('buyer@example.com')).expires).toBe(new Date((NOW_S + 60 * 86_400) * 1000 + 3 * 86_400_000).toISOString());
        expect(calls.some((c) => /\/v1\/subscriptions\/sub_1\?expand%5B%5D=latest_invoice$/.test(c.url))).toBe(true);
    });

    test('an unpaid plan-switch invoice never takes away the part the switch replaces', async () => {
        await deliver(completed);  // Plus, paid to +30 days
        const before = await ent('buyer@example.com');
        // switched to Pro on the same subscription; the proration invoice is still open; the period began in the past
        subs.sub_1 = sub({ key: 'gop_pro_monthly', start: NOW_S - 10 * 86_400, invoice: 'open' });
        expect((await deliver({ id: 'evt_sw', type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } })).status).toBe(200);
        expect(await ent('buyer@example.com')).toEqual(before);
        subs.sub_1 = sub({ key: 'gop_pro_monthly', start: NOW_S - 10 * 86_400 });
        await deliver({ id: 'evt_sw2', type: 'invoice.paid', data: { object: { parent: { subscription_details: { subscription: 'sub_1' } } } } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'pro', sub: 'sub_1' });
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
        const mails = () => calls.filter((c) => c.url.startsWith('https://api.resend.com/'));
        expect((await deliver(first)).status).toBe(200);
        expect(mails()).toHaveLength(0);
        subs.sub_1 = sub({ status: 'past_due' });
        resendDown = true;
        const r = await deliver({ ...first, id: 'evt_f2', data: { object: { ...first.data.object, billing_reason: 'subscription_cycle' } } });
        expect(r.status).toBe(503);
        expect(await kv.get('bill:evt:evt_f2')).toBeNull();
        resendDown = false;
        const tried = mails().length;
        expect((await deliver({ ...first, id: 'evt_f2', data: { object: { ...first.data.object, billing_reason: 'subscription_cycle' } } })).status).toBe(200);
        expect(mails()).toHaveLength(tried + 1);
        expect(mails().at(-1)!.headers['Idempotency-Key']).toBe('stripe-evt_f2');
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
    const as = async (email: string) => ({ cookie: `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}` });
    const buy = (fields: Record<string, string>, preview = true, headers: Record<string, string> = {}) => checkout({
        request: new Request('https://gameonpaper.com/billing/checkout', {
            method: 'POST', body: new URLSearchParams({ terms: TERMS_VERSION, ...fields }).toString(),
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
            'subscription_data[metadata][gop_plan]': 'gop_plus_annual', 'subscription_data[metadata][gop_price]': 'price_x',
            'automatic_tax[enabled]': 'true',
            'metadata[gop_terms]': TERMS_VERSION, 'subscription_data[metadata][gop_terms]': TERMS_VERSION,
            success_url: 'https://gameonpaper.com/billing/success?session_id={CHECKOUT_SESSION_ID}',
        });
        expect(made.get('client_reference_id')).toMatch(/^[0-9a-f]{32}$/);
        const at = made.get('metadata[gop_terms_at]')!;
        expect(new Date(at).toISOString()).toBe(at);
        expect(Math.abs(Date.now() - Date.parse(at))).toBeLessThan(60_000);
        expect(made.get('subscription_data[metadata][gop_terms_at]')).toBe(at);
        expect(await kv.get('bill:open:a@example.com', 'json')).toBeNull();  // a typed address's checkouts are never tracked
    });

    test.each([
        ['gop_plus_annual', '/pricing?billing=terms#plus'], ['gop_pro_monthly', '/pricing?billing=terms#pricing-card'],
    ])('%s: no agreement to today\'s terms, no sale: back to the card, and Stripe is never asked', async (plan, to) => {
        for (const terms of ['', 'on', 'draft-2026-01-01', `${TERMS_VERSION} `]) {
            const r = await buy({ plan, email: 'a@example.com', terms });
            expect([r.status, r.headers.get('location')], JSON.stringify(terms)).toEqual([303, to]);
        }
        const none = await checkout({
            request: new Request('https://gameonpaper.com/billing/checkout', {
                method: 'POST', body: `plan=${plan}&email=a%40example.com`, headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://gameonpaper.com' },
            }),
            locals: { preview: true },
        } as any);
        expect(none.headers.get('location')).toBe(to);
        expect((await buy({ plan, terms: '' }, true, await as('a@example.com'))).headers.get('location')).toBe(to);
        expect(calls.filter((c) => c.url.includes('api.stripe.com'))).toEqual([]);
    });

    test('a second attempt expires the first; one already paid sends a signed-in buyer to manage it', async () => {
        await buy({ plan: 'gop_plus_annual' }, true, await as('a@example.com'));
        expect(await kv.get('bill:open:a@example.com', 'json')).toEqual(['cs_test_1']);
        await buy({ plan: 'gop_plus_monthly' }, true, await as('a@example.com'));
        expect(calls.some((c) => c.url.includes('/checkout/sessions/cs_test_1/expire'))).toBe(true);
        sessionStatus = 'complete';
        const before = calls.length;
        expect((await buy({ plan: 'gop_plus_annual' }, true, await as('a@example.com'))).headers.get('location')).toBe('/pricing?billing=subscribed#plus');
        expect(calls.slice(before).some((c) => c.url.includes('/expire'))).toBe(false);
        // still paid on the next click, until the webhook lands
        expect((await buy({ plan: 'gop_plus_annual' }, true, await as('a@example.com'))).headers.get('location')).toBe('/pricing?billing=subscribed#plus');
    });

    test('an open checkout Stripe cannot confirm blocks a new one; a failed tracking write still sends the buyer on', async () => {
        await buy({ plan: 'gop_plus_annual' }, true, await as('a@example.com'));
        sessionStatus = 'error';
        const before = calls.length;
        expect((await buy({ plan: 'gop_plus_annual' }, true, await as('a@example.com'))).headers.get('location')).toBe('/pricing?billing=retry#plus');
        expect(calls.slice(before).some((c) => c.url.endsWith('/v1/checkout/sessions'))).toBe(false);
        expect(await kv.get('bill:open:a@example.com', 'json')).toEqual(['cs_test_1']);
        sessionStatus = 'open';
        await kv.delete('bill:open:a@example.com');
        const put = kv.put.bind(kv);
        vi.spyOn(kv, 'put').mockImplementation(async (k, ...rest) => {
            if (k.startsWith('bill:open:')) throw new Error('KV down');
            return put(k, ...rest);
        });
        expect((await buy({ plan: 'gop_plus_annual' }, true, await as('a@example.com'))).headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
    });

    test('only a signed-in buyer is checked for a plan they hold; a typed address learns nothing', async () => {
        await kv.put('pro:cust:b@example.com', 'cus_b');
        vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ data: [{ status: 'active' }], has_more: false })));
        expect((await buy({ plan: 'gop_plus_annual' }, true, await as('b@example.com'))).headers.get('location')).toBe('/pricing?billing=subscribed#plus');
        // the same address typed by anyone: straight to Stripe, no subscription lookup
        const before = calls.length;
        expect((await buy({ plan: 'gop_plus_annual', email: 'b@example.com' })).headers.get('location')).toMatch(/^https:\/\/checkout\.stripe\.com\//);
        expect(calls.slice(before).some((c) => c.url.includes('/v1/subscriptions?'))).toBe(false);
        const typed = new URLSearchParams(calls.filter((c) => c.url.endsWith('/v1/checkout/sessions')).at(-1)!.body);
        expect(typed.get('customer')).toBeNull();
        expect(typed.get('customer_email')).toBe('b@example.com');
        expect(await kv.get('bill:open:b@example.com')).toBeNull();

        await kv.put('pro:ent:c@example.com', JSON.stringify({ tier: 'pro', expires: new Date(Date.now() + 9e9).toISOString() }));
        expect((await buy({ plan: 'gop_plus_annual' }, true, await as('c@example.com'))).headers.get('location')).toBe('/pricing?billing=included#plus');
        expect((await buy({ plan: 'gop_plus_annual', email: 'c@example.com' })).headers.get('location')).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    });

    test('unconfigured (either secret missing) or no email: back to the card with a reason', async () => {
        expect((await buy({ plan: 'gop_pro_monthly' })).headers.get('location')).toBe('/pricing?billing=email#pricing-card');
        delete secrets.STRIPE_WEBHOOK_SECRET;  // a Checkout with no webhook would charge and never grant
        expect((await buy({ plan: 'gop_pro_monthly', email: 'a@example.com' })).headers.get('location')).toBe('/pricing?billing=unavailable#pricing-card');
        secrets.STRIPE_WEBHOOK_SECRET = WHSEC;
        delete secrets.STRIPE_SECRET_KEY;
        expect((await buy({ plan: 'gop_pro_monthly', email: 'a@example.com' })).headers.get('location')).toBe('/pricing?billing=unavailable#pricing-card');
    });
    describe('abuse guards', () => {
        const made = () => calls.filter((c) => c.url.endsWith('/v1/checkout/sessions')).length;
        afterEach(() => { delete memEnv.CHECKOUT_RATE; });

        test('CHECKOUT_RATE limits each IP (an IPv6 visitor by /64) before Stripe is asked; a limiter error fails open', async () => {
            const keys: string[] = [];
            let left = 1;
            memEnv.CHECKOUT_RATE = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: left-- > 0 }; } };
            const ip = { 'cf-connecting-ip': '2001:db8:1:2:a:b:c:d' };
            expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com' }, true, ip)).status).toBe(303);
            const r = await buy({ plan: 'gop_plus_annual', email: 'a@example.com' }, true, ip);
            expect(r.status).toBe(429);
            expect(r.headers.get('retry-after')).toBe('60');
            expect(keys).toEqual(['checkout:2001:db8:1:2::/64', 'checkout:2001:db8:1:2::/64']);
            expect(made()).toBe(1);
            expect([...kv.m.keys()].some((k) => k.startsWith('bill:rate:'))).toBe(false);  // the KV counter is gone
            memEnv.CHECKOUT_RATE = { limit: async () => { throw new Error('binding down'); } };
            vi.spyOn(console, 'warn').mockImplementation(() => {});
            // Turnstile off: a typed address would have no guard left, so it goes back to try again; a signed-in buyer goes on
            expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com' })).headers.get('location')).toBe('/pricing?billing=retry#plus');
            expect((await buy({ plan: 'gop_plus_annual' }, true, await as('b@example.com'))).headers.get('location'))
                .toBe('https://checkout.stripe.com/c/pay/cs_test_1');
            // Turnstile on: it fails open, and Turnstile still decides
            Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' });
            expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com', 'cf-turnstile-response': 'tok' })).headers.get('location'))
                .toBe('https://checkout.stripe.com/c/pay/cs_test_1');
        });

        test('with both guards on, the limiter answers first: no siteverify call for a limited post', async () => {
            Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' });
            memEnv.CHECKOUT_RATE = { limit: async () => ({ success: false }) };
            expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com' })).status).toBe(429);
            expect(calls.some((c) => c.url.includes('/siteverify'))).toBe(false);
        });

        test('Turnstile on: a typed address needs a valid checkout token; a signed-in buyer does not', async () => {
            Object.assign(secrets, { TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' });
            const none = await buy({ plan: 'gop_plus_annual', email: 'a@example.com' });
            expect(none.headers.get('location')).toBe('/pricing?billing=human#plus');
            siteverify = { success: true, action: 'pricing-request', hostname: 'gameonpaper.com' };  // another form's token
            expect((await buy({ plan: 'gop_plus_annual', email: 'a@example.com', 'cf-turnstile-response': 'tok' })).headers.get('location')).toBe('/pricing?billing=human#plus');
            expect(made()).toBe(0);
            siteverify = { success: true, action: 'checkout', hostname: 'gameonpaper.com' };
            const ok = await buy({ plan: 'gop_plus_annual', email: 'a@example.com', 'cf-turnstile-response': 'tok' });
            expect(ok.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
            expect(new URLSearchParams(calls.find((c) => c.url.includes('/siteverify'))!.body).get('response')).toBe('tok');
            const signedIn = await buy({ plan: 'gop_plus_annual' }, true, await as('b@example.com'));
            expect(signedIn.headers.get('location')).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
            expect(made()).toBe(2);
            // a forged or garbage session cookie is not signed in: it still needs the widget
            const forged = await buy({ plan: 'gop_plus_annual', email: 'a@example.com' }, true, { cookie: `${PRO_COOKIE}=bogus.cookie` });
            expect(forged.headers.get('location')).toBe('/pricing?billing=human#plus');
            expect(made()).toBe(2);
        });
    });
});

describe('refunds and disputes end access (owner decision 3)', () => {
    const at = NOW_S;
    const h0 = { refunds: [], disputes: [], lost: [], closed: [], refundedAt: 0 };
    const renewal = (o: { created: number; paid?: number; reason?: string }) => ({ status: 'paid', billing_reason: o.reason ?? 'subscription_cycle', amount_paid: o.paid ?? 4000, created: o.created });
    test('hold bookkeeping: idempotent adds, won drops, lost keeps, a later paid invoice lifts only refunds', () => {
        const r = addHold(addHold(null, 'refund', 'ch_1', at), 'refund', 'ch_1', at);
        expect(r).toEqual({ ...h0, refunds: ['ch_1'], refundedAt: at });
        const d = addHold(addHold(r, 'dispute', 'dp_1', at), 'dispute', 'dp_1', at);
        expect(d.disputes).toEqual(['dp_1']);
        expect(closeDispute(d, 'dp_1', 'won')).toEqual({ ...r, closed: ['dp_1'] });
        expect(closeDispute(d, 'dp_1', 'lost')).toMatchObject({ disputes: [], lost: ['dp_1'] });
        expect(closeDispute(d, 'dp_1', 'under_review')).toBe(d);
        // a late `created` after its `closed` (won or lost) never reopens it, and a lost one stays lost
        expect(addHold(closeDispute(d, 'dp_1', 'lost'), 'dispute', 'dp_1', at)).toMatchObject({ disputes: [], lost: ['dp_1'] });
        // won first (funds reinstated), then a `lost` delivered late: still won
        expect(closeDispute(closeDispute(d, 'dp_1', 'won'), 'dp_1', 'lost')).toEqual({ ...r, closed: ['dp_1'] });
        expect(addHold(closeDispute(null, 'dp_9', 'won'), 'dispute', 'dp_9', at)).toEqual({ ...h0, closed: ['dp_9'] });
        // an appeal won after a loss gives it back
        expect(closeDispute(closeDispute(d, 'dp_1', 'lost'), 'dp_1', 'won')).toMatchObject({ lost: [], disputes: [], refunds: ['ch_1'] });
        // an unknown outcome holds it as open, for a human, even with no `created` seen yet
        expect(closeDispute(null, 'dp_1', 'prevented')).toEqual({ ...h0, disputes: ['dp_1'] });
        expect(liftRefunds(d, renewal({ created: at + 1 }))).toEqual({ ...d, refunds: [] });
        expect(liftRefunds(d, renewal({ created: at }))).toBe(d);  // the refunded invoice itself, delivered late
        expect(liftRefunds(d, renewal({ created: at + 1, paid: 0 }))).toBe(d);  // a $0 invoice is no payment
        expect(liftRefunds(d, renewal({ created: at + 1, reason: 'subscription_update' }))).toBe(d);  // a plan switch's proration
        expect(liftRefunds(d, { ...renewal({ created: at + 1 }), status: 'open' })).toBe(d);  // not paid yet
        // paid, not made, after the refund: a renewal drafted before it and charged after it lifts; one paid before doesn't
        expect(liftRefunds(d, { ...renewal({ created: at - 60 }), status_transitions: { paid_at: at + 1 } })).toEqual({ ...d, refunds: [] });
        expect(liftRefunds(d, { ...renewal({ created: at + 1 }), status_transitions: { paid_at: at - 1 } })).toBe(d);
        expect(parseHold({ refunds: [], disputes: [], lost: [] })).toBeNull();
        expect(parseHold({ closed: ['dp_1'] })).toEqual({ ...h0, closed: ['dp_1'] });  // kept: remembers the close
        expect(parseHold({ refunds: ['ch_1', 7] })).toEqual({ ...h0, refunds: ['ch_1'] });
    });

    test('periodOver: only when every line ended by then; no period counts as current', () => {
        expect(periodOver(invoice({ end: at - 1 }), at)).toBe(true);
        expect(periodOver(invoice({ end: at + 1 }), at)).toBe(false);
        expect(periodOver({ lines: { data: [] } }, at)).toBe(false);
        expect(periodOver({ lines: { data: [{ period: { end: at - 1 } }], has_more: true } }, at)).toBe(false);  // lines unseen
    });

    test('a held subscription ends its part whatever its status; a hand-made grant stays', () => {
        const now = NOW_S * 1000;
        const s = { ...subscriptionState(sub()), hold: 'refund ch_1' };
        const granted = applySubscription(null, subscriptionState(sub()), now);
        expect(applySubscription(granted.changed ? granted.row : null, s, now)).toMatchObject({ changed: true, row: null });
        const manual = { tier: 'plus', expires: new Date(now + 90 * 86_400_000).toISOString() };
        expect(applySubscription(manual, s, now).changed).toBe(false);
    });

    const completed = { id: 'evt_c1', type: 'checkout.session.completed', livemode: false,
        data: { object: { id: 'cs_test_1', mode: 'subscription', customer: 'cus_1', subscription: 'sub_1', metadata: { gop_email: 'buyer@example.com' } } } };
    const charge = (o: Partial<{ id: string; refunded: boolean; amount_refunded: number; pi: string | null }> = {}) => ({
        id: o.id ?? 'ch_1', object: 'charge', amount: 4000, amount_refunded: o.amount_refunded ?? 4000, currency: 'usd', refunded: o.refunded ?? true,
        payment_intent: o.pi === undefined ? 'pi_1' : o.pi, customer: 'cus_1', billing_details: { email: 'buyer@example.com' }, livemode: false,
    });
    const refund = (id: string, c = charge()) => ({ id, object: 'event', type: 'charge.refunded', created: NOW_S, livemode: false, data: { object: c } });
    const dispute = (id: string, type: string, o: Partial<{ id: string; status: string; pi: string }> = {}) => ({
        id, object: 'event', type, created: NOW_S, livemode: false, data: { object: {
            id: o.id ?? 'dp_1', object: 'dispute', amount: 4000, currency: 'usd', reason: 'fraudulent', status: o.status ?? 'needs_response',
            charge: 'ch_1', payment_intent: o.pi ?? 'pi_1', evidence_details: { due_by: NOW_S + 7 * 86_400 } } },
    });
    const updated = (id: string) => ({ id, type: 'customer.subscription.updated', data: { object: { id: 'sub_1' } } });
    const discord = () => calls.filter((c) => c.url.startsWith('https://discord.com/')).map((c) => JSON.parse(c.body));
    const hold = () => kv.get('bill:hold:sub_1', 'json');

    // Pause the first owner lookup. A second webhook can finish before
    // the first takes the guard. No ordering based on timers or sleeps.
    function duringLookup(other: () => Promise<void>) {
        const real = vi.mocked(fetch).getMockImplementation()!;
        let once = true;
        vi.mocked(fetch).mockImplementation(async (url: any, init?: any) => {
            if (once && String(url).includes('/v1/subscriptions/sub_1?')) {
                once = false;
                await other();
            }
            return real(url, init);
        });
    }

    test('a dispute delayed behind a refund keeps both and a later win lifts only that dispute', async () => {
        await deliver(completed);
        duringLookup(async () => { expect((await deliver(refund('evt_parallel'))).status).toBe(200); });
        expect((await deliver(dispute('evt_open', 'charge.dispute.created'))).status).toBe(200);
        expect(await hold()).toMatchObject({ disputes: ['dp_1'], refunds: ['ch_1'] });
        await deliver(dispute('evt_win', 'charge.dispute.closed', { status: 'won' }));
        expect(await hold()).toMatchObject({ disputes: [], closed: ['dp_1'], refunds: ['ch_1'] });
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('a closing dispute cannot clear a second dispute opened during the lookup', async () => {
        await deliver(completed);
        await deliver(dispute('evt_open', 'charge.dispute.created'));
        duringLookup(async () => { await deliver(dispute('evt_other', 'charge.dispute.created', { id: 'dp_2' })); });
        expect((await deliver(dispute('evt_win', 'charge.dispute.closed', { status: 'won' }))).status).toBe(200);
        expect(await hold()).toMatchObject({ disputes: ['dp_2'], closed: ['dp_1'] });
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('stale missing hold defers an event without recording it, then retry merges the current hold', async () => {
        await deliver(completed);
        await deliver(refund('evt_refunded'));
        const get = kv.get.bind(kv);
        const stale = vi.spyOn(kv, 'get').mockImplementation((k, type) => k === 'bill:hold:sub_1' ? Promise.resolve(null) : get(k, type));
        const event = dispute('evt_wait', 'charge.dispute.created');
        expect((await deliver(event)).status).toBe(503);
        stale.mockRestore();
        expect(await kv.get('bill:evt:evt_wait')).toBeNull();
        expect(await hold()).toMatchObject({ refunds: ['ch_1'], disputes: [] });
        expect((await deliver(event)).status).toBe(200);
        expect(await hold()).toMatchObject({ refunds: ['ch_1'], disputes: ['dp_1'] });
    });

    test('syncing a sibling cannot restore a grant from a stale hold read', async () => {
        await deliver(completed);
        await deliver(refund('evt_refunded'));
        subs.sub_2 = sub({ id: 'sub_2', status: 'canceled', end: NOW_S - 1 });
        const get = kv.get.bind(kv);
        const stale = vi.spyOn(kv, 'get').mockImplementation((k, type) => k === 'bill:hold:sub_1' ? Promise.resolve(null) : get(k, type));
        const event = { ...updated('evt_sibling'), data: { object: { id: 'sub_2' } } };
        expect((await deliver(event)).status).toBe(503);
        stale.mockRestore();
        expect(await kv.get('bill:evt:evt_sibling')).toBeNull();
        expect(await ent('buyer@example.com')).toBeNull();
        expect((await deliver(event)).status).toBe(200);
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('a full refund of the current period ends access at once and holds it; a later paid period gives it back', async () => {
        await deliver(completed);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        const r = await deliver(refund('evt_r1'));
        expect(r.status).toBe(200);
        expect(await ent('buyer@example.com')).toBeNull();
        expect(await hold()).toEqual({ refunds: ['ch_1'], disputes: [], lost: [], closed: [], refundedAt: NOW_S });
        expect(await kv.get('bill:evt:evt_r1')).toMatch(/: sub_1 held \(refund ch_1\)/);
        const post = discord().at(-1)!;
        expect(post.thread_name).toBe('Refund 40.00 USD (full)');
        expect(post.content ?? JSON.stringify(post)).toContain('Access: sub_1 held');
        // a redelivery is not applied twice
        const before = calls.length;
        expect(await (await deliver(refund('evt_r1'))).text()).toBe('already applied');
        expect(calls.length).toBe(before);
        // Stripe still bills it, and still says active: a later event never re-grants a held subscription
        await deliver(updated('evt_u1'));
        expect(await ent('buyer@example.com')).toBeNull();
        // the refunded invoice's own invoice.paid, delivered late, lifts nothing
        subs.sub_1.latest_invoice = invoice();
        await deliver({ id: 'evt_i1', type: 'invoice.paid', data: { object: invoice() } });
        expect(await ent('buyer@example.com')).toBeNull();
        // a plan switch's proration paid after it doesn't buy the period back
        subs.sub_1.latest_invoice = invoice({ id: 'in_p', created: NOW_S + 30, paid: 300, reason: 'subscription_update' });
        await deliver({ id: 'evt_i1p', type: 'invoice.paid', data: { object: subs.sub_1.latest_invoice } });
        expect(await ent('buyer@example.com')).toBeNull();
        // the next period paid: access comes back, the hold is gone
        subs.sub_1.latest_invoice = invoice({ id: 'in_2', created: NOW_S + 60, reason: 'subscription_cycle' });
        await deliver({ id: 'evt_i2', type: 'invoice.paid', data: { object: subs.sub_1.latest_invoice } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await hold()).toBeNull();
    });

    test('a partial refund, or a full refund of a period already over, leaves access alone', async () => {
        await deliver(completed);
        const granted = await ent('buyer@example.com');
        await deliver(refund('evt_p1', charge({ refunded: false, amount_refunded: 1000 })));
        expect(calls.some((c) => c.url.includes('invoice_payments'))).toBe(false);
        expect(await ent('buyer@example.com')).toEqual(granted);
        expect(await kv.get('bill:evt:evt_p1')).toMatch(/: partial refund: access unchanged/);
        expect(discord().at(-1)!.thread_name).toBe('Refund 10.00 USD (partial)');
        payments.pi_0 = invoice({ id: 'in_0', created: NOW_S - 40 * 86_400, end: NOW_S - 10 * 86_400 });
        await deliver(refund('evt_p2', charge({ id: 'ch_0', pi: 'pi_0' })));
        expect(await ent('buyer@example.com')).toEqual(granted);
        expect(await hold()).toBeNull();
        expect(await kv.get('bill:evt:evt_p2')).toMatch(/period already over/);
    });

    test('a refund or dispute on a payment that is no subscription invoice changes nothing and asks for a hand', async () => {
        await deliver(completed);
        const granted = await ent('buyer@example.com');
        await deliver(refund('evt_n1', charge({ pi: 'pi_unknown' })));
        await deliver(refund('evt_n2', charge({ pi: null })));
        await deliver(dispute('evt_n3', 'charge.dispute.created', { pi: 'pi_unknown' }));
        expect(await ent('buyer@example.com')).toEqual(granted);
        expect(await kv.get('bill:evt:evt_n3')).toMatch(/: not a subscription payment: access unchanged; end any by hand/);
    });

    test('a dispute ends access at once; won gives it back', async () => {
        await deliver(completed);
        await deliver(dispute('evt_d1', 'charge.dispute.created'));
        expect(await ent('buyer@example.com')).toBeNull();
        expect(await hold()).toMatchObject({ disputes: ['dp_1'], refunds: [] });
        expect(discord().at(-1)!.thread_name).toBe('Dispute 40.00 USD: fraudulent');
        // a renewal paid while it's open doesn't lift a dispute
        subs.sub_1.latest_invoice = invoice({ id: 'in_3', created: NOW_S + 60, reason: 'subscription_cycle' });
        await deliver({ id: 'evt_i3', type: 'invoice.paid', data: { object: subs.sub_1.latest_invoice } });
        expect(await ent('buyer@example.com')).toBeNull();
        // Stripe sends funds_reinstated beside `closed` for a win: whichever comes first restores access, and only
        // `closed` announces it (one alert)
        const before = discord().length;
        await deliver(dispute('evt_d2r', 'charge.dispute.funds_reinstated', { status: 'won' }));
        expect(discord()).toHaveLength(before);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        await deliver(dispute('evt_d2', 'charge.dispute.closed', { status: 'won' }));
        expect(discord()).toHaveLength(before + 1);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await kv.get('bill:evt:evt_d2')).toMatch(/: sub_1 not held/);
        expect(await hold()).toMatchObject({ closed: ['dp_1'], disputes: [] });
        // the funds coming back afterwards changes nothing and posts nothing more
        const posts = discord().length;
        await deliver(dispute('evt_d2f', 'charge.dispute.funds_reinstated', { status: 'won' }));
        expect(discord()).toHaveLength(posts);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus' });
        expect(discord().at(-1)!.thread_name).toBe('Dispute won 40.00 USD');
        // a `lost` close delivered after the funds came back changes nothing
        await deliver(dispute('evt_d2l', 'charge.dispute.closed', { status: 'lost' }));
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
    });

    test('a close with an unknown outcome holds even before its `created`; a sync that fails part-way still ends a held part', async () => {
        await deliver(completed);
        await deliver(dispute('evt_x1', 'charge.dispute.closed', { status: 'prevented' }));
        expect(await ent('buyer@example.com')).toBeNull();
        expect(await kv.get('bill:evt:evt_x1')).toMatch(/held \(dispute dp_1\) \(outcome prevented: decide by hand\)/);
        await deliver(dispute('evt_x2', 'charge.dispute.closed', { status: 'won' }));
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        // the address's other subscriptions unreadable: this one's part ends now; the retry applies the rest
        const real = vi.mocked(fetch).getMockImplementation()!;
        let failOnce = true;
        vi.mocked(fetch).mockImplementation(async (url: any, init?: any) => {
            if (failOnce && String(url).includes('/v1/subscriptions/search?')) { failOnce = false; return new Response('{"error":{}}', { status: 500 }); }
            return real(url, init);
        });
        expect((await deliver(refund('evt_x3'))).status).toBe(503);
        expect(await ent('buyer@example.com')).toBeNull();
        expect((await deliver(refund('evt_x3'))).status).toBe(200);
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('a lost dispute holds for good; an unknown outcome stays held; two open disputes must both close', async () => {
        await deliver(completed);
        await deliver(dispute('evt_d1', 'charge.dispute.created'));
        await deliver(dispute('evt_d2', 'charge.dispute.created', { id: 'dp_2' }));
        await deliver(dispute('evt_d3', 'charge.dispute.closed', { status: 'won' }));
        expect(await ent('buyer@example.com')).toBeNull();
        expect(await hold()).toMatchObject({ disputes: ['dp_2'] });
        await deliver(dispute('evt_d4', 'charge.dispute.closed', { id: 'dp_2', status: 'something_new' }));
        expect(await kv.get('bill:evt:evt_d4')).toMatch(/decide by hand/);
        expect(await hold()).toMatchObject({ disputes: ['dp_2'] });
        await deliver(dispute('evt_d5', 'charge.dispute.closed', { id: 'dp_2', status: 'lost' }));
        expect(await hold()).toMatchObject({ disputes: [], lost: ['dp_2'] });
        subs.sub_1.latest_invoice = invoice({ id: 'in_4', created: NOW_S + 60, reason: 'subscription_cycle' });
        await deliver({ id: 'evt_i4', type: 'invoice.paid', data: { object: subs.sub_1.latest_invoice } });
        await deliver(updated('evt_u2'));
        expect(await ent('buyer@example.com')).toBeNull();
        // an appeal won later (funds reinstated) gives it back
        await deliver(dispute('evt_d6', 'charge.dispute.funds_reinstated', { id: 'dp_2', status: 'won' }));
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
    });

    test('out of order: a close before its open never holds; a refund landing after the next renewal was paid lifts at once', async () => {
        await deliver(completed);
        await deliver(dispute('evt_o1', 'charge.dispute.closed', { status: 'won' }));
        await deliver(dispute('evt_o2', 'charge.dispute.created'));
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await hold()).toMatchObject({ disputes: [], closed: ['dp_1'] });
        // a full refund made on the period's last day, delivered after the next period's renewal was paid
        subs.sub_1.latest_invoice = invoice({ id: 'in_2', created: NOW_S + 60, reason: 'subscription_cycle' });
        // the hold is decided (added, then lifted) in memory and written once: KV takes one write a second per key
        const put = vi.spyOn(kv, 'put');
        const del = vi.spyOn(kv, 'delete');
        await deliver(refund('evt_o3'));
        const holdWrites = [...put.mock.calls, ...del.mock.calls].filter(([k]) => k === 'bill:hold:sub_1');
        expect(holdWrites).toHaveLength(1);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await kv.get('bill:evt:evt_o3')).not.toMatch(/held \(refund/);
    });

    test('one of several payments of an invoice, refunded in full, leaves access alone; a Payment Link subscription says so', async () => {
        await deliver(completed);
        const granted = await ent('buyer@example.com');
        payments.pi_1 = { ...invoice(), amount_paid: 8000 };
        await deliver(refund('evt_m1'));
        expect(await ent('buyer@example.com')).toEqual(granted);
        expect(await kv.get('bill:evt:evt_m1')).toMatch(/refunded 4000 of the 8000 paid/);
        subs.sub_9 = sub({ id: 'sub_9', email: null });
        payments.pi_9 = invoice({ sub: 'sub_9' });
        await deliver(refund('evt_m2', charge({ id: 'ch_9', pi: 'pi_9' })));
        expect(await kv.get('bill:evt:evt_m2')).toMatch(/not a Checkout subscription \(no gop_email\): access unchanged/);
        expect(await kv.get('bill:hold:sub_9')).toBeNull();  // never applied here, so never stored
    });

    test('manual subscriptions report losses and reinstated appeals without writing access or holds', async () => {
        subs.sub_1 = sub({ email: null });
        expect((await deliver(dispute('evt_loss', 'charge.dispute.closed', { status: 'lost' }))).status).toBe(200);
        expect(JSON.stringify(discord().at(-1))).toContain('sub_1 held (dispute lost dp_1)');
        expect(await hold()).toBeNull();
        const lost = { disputes: [], refunds: [], lost: ['dp_1'], closed: [], refundedAt: 0 };
        await kv.put('bill:hold:sub_1', JSON.stringify(lost));
        const count = discord().length;
        expect((await deliver(dispute('evt_appeal', 'charge.dispute.funds_reinstated', { status: 'won' }))).status).toBe(200);
        expect(discord()).toHaveLength(count + 1);
        expect(JSON.stringify(discord().at(-1))).toContain('sub_1 not held');
        expect(await hold()).toEqual(lost);
        expect(await ent('buyer@example.com')).toBeNull();
    });

    test('a refund made beside an open dispute outlives a won dispute', async () => {
        await deliver(completed);
        await deliver(dispute('evt_d1', 'charge.dispute.created', { status: 'warning_needs_response' }));
        await deliver(refund('evt_r2'));
        await deliver(dispute('evt_d2', 'charge.dispute.closed', { status: 'warning_closed' }));
        expect(await ent('buyer@example.com')).toBeNull();
        expect(await hold()).toMatchObject({ refunds: ['ch_1'], disputes: [] });
    });

    test('a new subscription is new money: never held by an old one', async () => {
        await deliver(completed);
        await deliver(refund('evt_r1'));
        subs.sub_2 = sub({ id: 'sub_2', key: 'gop_pro_annual' });
        await deliver({ ...completed, id: 'evt_c2', data: { object: { ...completed.data.object, id: 'cs_test_2', subscription: 'sub_2' } } });
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'pro', sub: 'sub_2' });
    });

    test('a Stripe outage still alerts once (access undecided), answers 503 unmarked; the retry applies it and alerts the outcome', async () => {
        await deliver(completed);
        stripeStatus = 403;  // e.g. a key without Invoices: read
        expect((await deliver(refund('evt_r1'))).status).toBe(503);
        expect((await deliver(refund('evt_r1'))).status).toBe(503);
        const undecided = discord().filter((p) => JSON.stringify(p).includes('not decided yet (Stripe 403)'));
        expect(undecided).toHaveLength(1);  // once per event, not once per retry
        expect(await hold()).toBeNull();
        expect(await kv.get('bill:evt:evt_r1')).toBeNull();
        stripeStatus = 0;
        discordStatus = 500;
        expect((await deliver(refund('evt_r1'))).status).toBe(503);
        expect(await ent('buyer@example.com')).toBeNull();  // the hold is written before the alert
        discordStatus = 200;
        expect((await deliver(refund('evt_r1'))).status).toBe(200);
        expect(await hold()).toEqual({ refunds: ['ch_1'], disputes: [], lost: [], closed: [], refundedAt: NOW_S });
        // a 404 is final (marked done, never retried): the alert says to decide by hand, not to wait
        payments.pi_g = invoice({ sub: 'sub_gone' });
        expect(await (await deliver(refund('evt_g1', charge({ id: 'ch_g', pi: 'pi_g' })))).text()).toBe('not applied');
        expect(JSON.stringify(discord().at(-1))).toContain('not applied: Stripe has no such object');
    });

    test('an appeal won whose first try fails part-way (Stripe, or the alert) is applied and alerted on the retry', async () => {
        const lose = async (n: string) => {
            await deliver(dispute(`evt_${n}1`, 'charge.dispute.created', { id: `dp_${n}` }));
            await deliver(dispute(`evt_${n}2`, 'charge.dispute.closed', { id: `dp_${n}`, status: 'lost' }));
            expect(await ent('buyer@example.com')).toBeNull();
        };
        const won = (n: string) => dispute(`evt_${n}3`, 'charge.dispute.funds_reinstated', { id: `dp_${n}`, status: 'won' });
        const outcome = () => discord().filter((p) => JSON.stringify(p).includes('sub_1 not held')).length;
        await deliver(completed);
        // the sync fails after storing the lifted hold (the address's other subscriptions unreadable)
        await lose('a');
        const real = vi.mocked(fetch).getMockImplementation()!;
        let failOnce = true;
        vi.mocked(fetch).mockImplementation(async (url: any, init?: any) => {
            if (failOnce && String(url).includes('/v1/subscriptions/search?')) { failOnce = false; return new Response('{"error":{}}', { status: 500 }); }
            return real(url, init);
        });
        expect((await deliver(won('a'))).status).toBe(503);
        expect(await ent('buyer@example.com')).toBeNull();
        expect((await deliver(won('a'))).status).toBe(200);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(outcome()).toBe(1);
        // the alert fails after access came back
        await lose('b');
        discordStatus = 500;
        expect((await deliver(won('b'))).status).toBe(503);
        discordStatus = 200;
        expect((await deliver(won('b'))).status).toBe(200);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(outcome()).toBe(3);  // the failed post (recorded by the fake), then the retry's
    });

    test('/admin lift-hold re-applies the subscription from Stripe at once', async () => {
        const { POST: admin } = await import('../src/pages/admin/api/pro-entitlement');
        const lift = async (email: string) => {
            const form = new FormData();
            for (const [k, v] of [['email', email], ['sub', 'sub_1'], ['action', 'lift-hold']]) form.append(k, v);
            const res = await (admin as any)({ request: new Request('https://gameonpaper.com/admin/api/pro-entitlement', { method: 'POST', body: form }), locals: { preview: true, adminAuthed: true } });
            return decodeURIComponent(res.headers.get('Location')!);
        };
        await deliver(completed);
        await deliver(dispute('evt_d1', 'charge.dispute.closed', { id: 'dp_0', status: 'won' }));
        await deliver(refund('evt_r1'));
        expect(await ent('buyer@example.com')).toBeNull();
        duringLookup(async () => { await deliver(dispute('evt_new', 'charge.dispute.created')); });
        expect(await lift('buyer@example.com')).toContain('not fully applied');
        expect(await hold()).toMatchObject({ disputes: ['dp_1'], refunds: ['ch_1'] });
        expect(await ent('buyer@example.com')).toBeNull();
        expect(await lift('someone@else.com')).toMatch(/hold lifted on sub_1 \(buyer@example.com\).*the form said someone@else.com/);
        expect(await ent('buyer@example.com')).toMatchObject({ tier: 'plus', sub: 'sub_1' });
        expect(await hold()).toMatchObject({ refunds: [], closed: ['dp_0'] });  // the close stays remembered
        expect(await lift('buyer@example.com')).toContain('no hold on sub_1');
    });
});
