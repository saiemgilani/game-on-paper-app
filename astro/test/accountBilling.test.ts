/**
 * /account billing history and card on file (lane G7): read live from Stripe for the signed-in address's own stored
 * customer only. Owner isolation is the point: no request parameter ever reaches the customer filter.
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
import { cardView, invoiceRow } from '../src/utils/account';
import { money } from '../src/utils/billing';

const kv = memEnv.SESSION;
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const T = Math.floor(Date.parse('2026-11-01T12:00:00Z') / 1000);

/** Each customer's invoices, newest first, as Stripe holds them. */
const INVOICES: Record<string, any[]> = {
    cus_a: Array.from({ length: 12 }, (_, i) => ({
        id: `in_a${String(i).padStart(2, '0')}`, number: `A-${i}`, created: T - i * 30 * 86_400, total: 500, currency: 'usd',
        status: i === 0 ? 'open' : 'paid', hosted_invoice_url: `https://invoice.stripe.com/i/a${i}`, invoice_pdf: `https://pay.stripe.com/invoice/a${i}/pdf`,
    })),
    // a page of drafts only, with a paid invoice behind it
    cus_d: [...Array.from({ length: 10 }, (_, i) => ({ id: `in_d${String(i).padStart(2, '0')}`, status: 'draft', created: T, total: 1, currency: 'usd' })),
        { id: 'in_d10', number: 'D-10', created: T - 86_400, total: 500, currency: 'usd', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/d10', invoice_pdf: null }],
    cus_b: [{ id: 'in_b00', number: 'B-SECRET', created: T, total: 99_900, currency: 'usd', status: 'paid', hosted_invoice_url: 'https://invoice.stripe.com/i/bsecret', invoice_pdf: null }],
};
const CARDS: Record<string, any> = {
    cus_a: { invoice_settings: { default_payment_method: { card: { display_brand: 'visa', last4: '4242', exp_month: 4, exp_year: 2030 } } } },
    cus_b: { invoice_settings: { default_payment_method: { card: { brand: 'amex', last4: '0005', exp_month: 1, exp_year: 2031 } } } },
    cus_c: { invoice_settings: { default_payment_method: null } },  // as Checkout leaves it: the card is on the subscription
    cus_l: { invoice_settings: { default_payment_method: { card: { brand: 'visa', last4: '0077', exp_month: 1, exp_year: 2030 } } } },
    cus_s: { invoice_settings: { default_payment_method: null } },
};
/** Each customer's live subscriptions, with their own default card. */
const SUBS: Record<string, any[]> = {
    cus_c: [{ id: 'sub_c', default_payment_method: { card: { brand: 'mastercard', last4: '4444', exp_month: 9, exp_year: 2029 } } }],
    // a subscription charging Link while the customer's default is a card: Stripe charges the subscription's
    cus_l: [{ id: 'sub_l', default_payment_method: { type: 'link', link: {} } }],
    // a subscription with no default of its own: the customer's applies
    cus_a: [{ id: 'sub_a', default_payment_method: null }],
    // a newer incomplete subscription's card (its first payment failed) beside the live one's
    cus_i: [{ id: 'sub_i2', status: 'incomplete', default_payment_method: { card: { brand: 'visa', last4: '0341', exp_month: 1, exp_year: 2030 } } },
        { id: 'sub_i1', status: 'active', default_payment_method: { card: { brand: 'visa', last4: '4242', exp_month: 3, exp_year: 2031 } } }],
};
const SAVED: Record<string, any[]> = { cus_s: [{ card: { brand: 'discover', last4: '1117', exp_month: 2, exp_year: 2032 } }] };
let cardDown = false;
let calls: string[] = [];
let down = false;

beforeEach(() => {
    kv.m.clear();
    calls = [];
    down = false;
    cardDown = false;
    Object.assign(secrets, { PRO_COOKIE_SECRET: 'pro-secret', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const u = new URL(String(url));
        calls.push(`${u.pathname}${u.search}`);
        const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
        if (down) return json({ error: { message: 'down' } }, 500);
        if (u.pathname === '/v1/invoices') {
            // like Stripe: the customer filter first, then the cursor within that customer's list
            const list = INVOICES[u.searchParams.get('customer') ?? ''] ?? [];
            const after = u.searchParams.get('starting_after');
            const from = after ? list.findIndex((x) => x.id === after) : -1;
            if (after && from < 0) return json({ error: { message: 'No such invoice' } }, 400);
            const n = Number(u.searchParams.get('limit'));
            const page = list.slice(from + 1, from + 1 + n);
            return json({ data: page, has_more: from + 1 + n < list.length });
        }
        if (u.pathname === '/v1/subscriptions') return json({ data: SUBS[u.searchParams.get('customer') ?? ''] ?? [] });
        if (cardDown && u.pathname.startsWith('/v1/customers/')) return json({ error: { message: 'down' } }, 500);
        const pm = u.pathname.match(/^\/v1\/customers\/(cus_\w+)\/payment_methods$/);
        if (pm) return json({ data: SAVED[pm[1]] ?? [] });
        const c = u.pathname.match(/^\/v1\/customers\/(cus_\w+)$/);
        if (c) return CARDS[c[1]] ? json(CARDS[c[1]]) : json({ error: { message: 'No such customer' } }, 404);
        throw new Error(`unexpected fetch: ${url}`);
    }));
});
afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of Object.keys(secrets)) delete secrets[k];
});

const render = async (email: string, query = '') => {
    const { default: Page } = await import('../src/pages/account.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return (await container.renderToResponse(Page, {
        request: new Request(`https://gameonpaper.com/account${query}`, { headers: { cookie: `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}` } }),
        locals: { preview: true } as any,
    })).text();
};
const seedTwo = async () => {
    await kv.put('pro:cust:a@example.com', 'cus_a');
    await kv.put('pro:cust:b@example.com', 'cus_b');
    await kv.put('pro:ent:a@example.com', JSON.stringify({ tier: 'pro', expires: future(30) }));
};

describe('/account billing history', () => {
    test("shows the signed-in owner's invoices and card, and only theirs", async () => {
        await seedTwo();
        const html = await render('a@example.com');
        expect(html).toContain('visa ending 4242, expires 04/2030');
        expect(html).toContain('A-0');
        expect(html).toContain('A-9');
        expect(html).not.toContain('A-10');  // the second page
        expect(html).toContain('href="https://invoice.stripe.com/i/a0"');
        expect(html).toContain('>Pay</a>');  // the open one
        expect(html).toContain('href="https://pay.stripe.com/invoice/a1/pdf"');
        expect(html).toContain('5.00 USD');
        expect(html).not.toMatch(/B-SECRET|bsecret|0005|amex/);
        expect(calls.every((c) => !c.includes('cus_b'))).toBe(true);
        expect(calls.some((c) => c.startsWith('/v1/invoices?customer=cus_a'))).toBe(true);
    });

    test('no request parameter reaches the customer filter: a foreign cursor, an injected customer', async () => {
        await seedTwo();
        // another customer's invoice as the cursor: Stripe is still asked about cus_a only, and nothing of cus_b shows
        let html = await render('a@example.com', '?inv_after=in_b00&customer=cus_b');
        expect(html).not.toMatch(/B-SECRET|bsecret/);
        expect(calls.filter((c) => c.startsWith('/v1/invoices')).every((c) => c.includes('customer=cus_a') && !c.includes('cus_b'))).toBe(true);
        // a cursor that isn't an invoice id never reaches Stripe
        calls = [];
        html = await render('a@example.com', `?inv_after=${encodeURIComponent('in_a00&customer=cus_b')}`);
        expect(calls.find((c) => c.startsWith('/v1/invoices'))).toBe('/v1/invoices?customer=cus_a&limit=10');
        expect(html).toContain('A-0');
    });

    test('pages through older invoices and back to the newest', async () => {
        await seedTwo();
        let html = await render('a@example.com');
        expect(html).toContain('href="/account?inv_after=in_a09#account-billing"');
        expect(html).not.toContain('account-invoices-newest');
        html = await render('a@example.com', '?inv_after=in_a09');
        expect(html).toContain('A-10');
        expect(html).toContain('A-11');
        expect(html).not.toContain('>A-9<');
        expect(html).toContain('account-invoices-newest');
        expect(html).not.toContain('account-invoices-older');
    });

    test('a lapsed buyer still sees their history; an address with no Stripe customer gets no section and no calls', async () => {
        await kv.put('pro:cust:a@example.com', 'cus_a');
        expect(await render('a@example.com')).toContain('A-0');
        calls = [];
        const html = await render('c@example.com');
        expect(html).not.toContain('account-billing');
        expect(calls).toEqual([]);
    });

    test('Stripe down: the page still renders, saying history is unavailable, and logs no customer id', async () => {
        await seedTwo();
        down = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const html = await render('a@example.com');
        expect(html).toContain("Billing history isn't available right now");
        expect(html).toContain('Pro, through');
        expect(warn.mock.calls.flat().join(' ')).not.toContain('cus_a');
        warn.mockRestore();
    });
});

describe('/account billing: fallbacks', () => {
    test("Checkout's card, saved on the subscription rather than the customer, is the one shown", async () => {
        await kv.put('pro:cust:c@example.com', 'cus_c');
        const html = await render('c@example.com');
        expect(html).toContain('mastercard ending 4444, expires 09/2029');
        expect(calls.some((c) => c.startsWith('/v1/subscriptions?customer=cus_c'))).toBe(true);
        expect(calls.some((c) => c.includes('/payment_methods'))).toBe(false);
    });

    test("a card read that fails says so, not 'No card on file', while invoices still show", async () => {
        await seedTwo();
        cardDown = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const html = await render('a@example.com');
        expect(html).toMatch(/Card details aren(&#39;|')t available right now\./);
        expect(html).not.toContain('No card on file');
        expect(html).toContain('A-0');
        warn.mockRestore();
    });

    test("a subscription's own method wins over the customer's default, whatever its type; a saved card is the last resort", async () => {
        await kv.put('pro:cust:l@example.com', 'cus_l');
        let html = await render('l@example.com');
        expect(html).toContain('Paying with Link.');
        expect(html).not.toContain('0077');
        await kv.put('pro:cust:s@example.com', 'cus_s');
        html = await render('s@example.com');
        expect(html).toContain('discover ending 1117, expires 02/2032');
    });

    test('an outage while paging shows history unavailable, with one Stripe read and no retry', async () => {
        await seedTwo();
        down = true;
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const html = await render('a@example.com', '?inv_after=in_a09');
        expect(html).toMatch(/Billing history isn(&#39;|')t available/);
        expect(calls.filter((c) => c.startsWith('/v1/invoices'))).toHaveLength(1);
        warn.mockRestore();
    });

    test('a cursor Stripe refuses reads the first page; a cursor past the last invoice offers the way back', async () => {
        await seedTwo();
        let html = await render('a@example.com', '?inv_after=in_zz99');
        expect(html).toContain('A-0');
        expect(html).not.toContain("isn't available");
        expect(html).not.toContain('account-invoices-newest');
        html = await render('a@example.com', '?inv_after=in_a11');
        expect(html).toContain('id="account-invoices-end"');
        expect(html).toContain('account-invoices-newest');
    });
});

describe('/account billing: Sourcery fixes', () => {
    test('a page of drafts only still offers older invoices', async () => {
        await kv.put('pro:cust:d@example.com', 'cus_d');
        let html = await render('d@example.com');
        expect(html).not.toContain('id="account-invoices"');
        expect(html).toContain('href="/account?inv_after=in_d09#account-billing"');
        html = await render('d@example.com', '?inv_after=in_d09');
        expect(html).toContain('D-10');
    });

    test("a live subscription's card wins over a newer incomplete one's", async () => {
        await kv.put('pro:cust:i@example.com', 'cus_i');
        const html = await render('i@example.com');
        expect(html).toContain('visa ending 4242');
        expect(html).not.toContain('0341');
    });

    test('the card reads share one 5 s budget', async () => {
        await kv.put('pro:cust:s@example.com', 'cus_s');
        vi.useFakeTimers({ toFake: ['Date'] });
        const inner = fetch;
        // each Stripe read takes 1.5 s
        vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => { vi.setSystemTime(Date.now() + 1_500); return inner(...a); });
        const spy = vi.spyOn(AbortSignal, 'timeout');
        try {
            expect(await render('s@example.com')).toContain('discover ending 1117');
            const ms = spy.mock.calls.map(([m]) => m);
            expect(Math.max(...ms)).toBeLessThanOrEqual(5_000);
            expect(Math.min(...ms)).toBeLessThan(3_000);
        } finally { spy.mockRestore(); vi.useRealTimers(); }
    });

    test('amounts use the currency minor unit', () => {
        expect(money(500, 'usd')).toBe('5.00 USD');
        expect(money(500, 'jpy')).toBe('500 JPY');
        expect(money(1234, 'kwd')).toBe('1.234 KWD');
        expect(money(500, 'not a code')).toBe('5.00 NOT A CODE');
        expect(money(null, 'usd')).toBe('?');
    });
});

describe('utils/account invoice and card rows', () => {
    test('drafts are hidden; links must be https', () => {
        expect(invoiceRow({ id: 'in_1', status: 'draft' })).toBeNull();
        const r = invoiceRow({ id: 'in_1', status: 'paid', hosted_invoice_url: 'javascript:alert(1)', invoice_pdf: 'http://x' });
        expect(r?.hostedUrl).toBeNull();
        expect(r?.pdfUrl).toBeNull();
    });

    test('a card needs its last four; brand falls back; another method is named, not shown as a card', () => {
        expect(cardView({ card: { brand: 'visa', last4: '4242', exp_month: 1, exp_year: 2030 } })).toEqual({ brand: 'visa', last4: '4242', expMonth: 1, expYear: 2030 });
        expect(cardView({ type: 'us_bank_account' })).toMatchObject({ brand: 'a bank account', last4: null });
        expect(cardView({ type: 'card', card: {} })).toBeNull();
        expect(cardView(null)).toBeNull();
    });
});
