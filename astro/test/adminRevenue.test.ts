// The admin Revenue tab: its sums (utils/revenue.ts), its Stripe reads (resources/revenue.ts), its route and its page
// half (utils/adminRevenueTab.ts). The Stripe objects have the shape of the examples in Stripe's API reference
// (docs.stripe.com/api: invoices, refunds and disputes, 2026-11-18.endive), cut to the fields read; the names are made up.
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ secrets: {} as Record<string, string | undefined> }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => h.secrets[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { memKV, memEnv } from './helpers/memKV';
import { POST } from '../src/pages/admin/api/revenue';
import { REVENUE_PAGES } from '../src/resources/revenue';
import { amountText, checkEmpty, checkLine, checkRows, mrrNotes, revenueCells, revenueNotes, stripeUrl } from '../src/utils/adminRevenueTab';
import { disputeMoves, easternMonth, monthlyRecurring, monthlyRevenue, monthsTo } from '../src/utils/revenue';

const sec = (iso: string) => Date.parse(iso) / 1000;
const NOW = Date.parse('2026-12-30T15:00:00Z');
const OWNER = { adminAuthed: true, adminUser: { user: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' } };

let n = 0;
const invoice = (o: Record<string, any> = {}) => ({
    id: `in_${++n}`, object: 'invoice', status: 'paid', currency: 'usd', created: sec('2026-12-05T12:00:00Z'), amount_paid: 5500, livemode: true,
    customer: 'cus_NeZwdNtLEOXuvB', customer_email: 'jennyrosen@example.com',
    parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1', metadata: { gop_email: 'jennyrosen@example.com' } } },
    status_transitions: { finalized_at: null, marked_uncollectible_at: null, paid_at: sec(o.paid ?? '2026-12-05T12:00:00Z'), voided_at: null }, ...o,
});
const refund = (o: Record<string, any> = {}) => ({ id: `re_${++n}`, object: 'refund', amount: 1000, charge: 'ch_1', created: sec('2026-12-10T12:00:00Z'), currency: 'usd', status: 'succeeded', ...o });
const txn = (amount: number, iso: string, currency = 'usd') => ({ id: `txn_${++n}`, object: 'balance_transaction', amount, currency, created: sec(iso), fee: 1500, net: amount - 1500 });
const dispute = (o: Record<string, any> = {}) => ({ id: `du_${++n}`, object: 'dispute', amount: 5500, charge: 'ch_1', created: sec('2026-11-20T12:00:00Z'), currency: 'usd', status: 'needs_response', balance_transactions: [], ...o });
const sub = (o: Record<string, any> = {}, price: Record<string, any> = {}) => ({
    id: `sub_${++n}`, object: 'subscription', status: 'active', cancel_at_period_end: false, cancel_at: null, discounts: [], metadata: { gop_email: 'jennyrosen@example.com' },
    items: { object: 'list', data: [{ id: 'si_1', quantity: 1, price: { id: 'price_1', currency: 'usd', unit_amount: 5500, recurring: { interval: 'year', interval_count: 1, usage_type: 'licensed' }, ...price } }] }, ...o,
});
const revenue = (o: Partial<Parameters<typeof monthlyRevenue>[0]>) => monthlyRevenue({ invoices: [], refunds: [], disputes: [], cappedAt: [], ...o }, NOW);

describe('revenue by month', () => {
    test('months are Eastern: an invoice paid at 03:00 UTC on the 1st belongs to the month before', () => {
        expect(easternMonth(sec('2026-12-01T03:00:00Z'))).toBe('2026-11');
        expect(easternMonth(sec('2026-12-01T05:00:00Z'))).toBe('2026-12');
        expect(easternMonth(sec('2026-07-01T03:59:00Z'))).toBe('2026-06');
        expect(monthsTo(NOW)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
        expect(monthsTo(Date.parse('2027-01-01T02:00:00Z')).at(-1)).toBe('2026-12');
    });

    test('paid less refunds less disputes, by the month each moved; months between are zero and earlier ones are left off', () => {
        const r = revenue({
            // made in September, paid in October: counted when it was paid
            invoices: [invoice({ created: sec('2026-09-28T12:00:00Z'), paid: '2026-10-02T12:00:00Z' }), invoice(), invoice({ amount_paid: 800 })],
            refunds: [refund()],
            disputes: [dispute({ status: 'lost', balance_transactions: [txn(-5500, '2026-11-20T12:00:00Z')] })],
        });
        expect(r.rows.map((x) => [x.month, x.payments, x.paid, x.refunds, x.disputes, x.net])).toEqual([
            ['2026-12', 2, 6300, 1000, 0, 5300],
            ['2026-11', 0, 0, 0, 5500, -5500],
            ['2026-10', 1, 5500, 0, 0, 5500],
        ]);
        expect(r.totals).toMatchObject([{ month: 'total', currency: 'usd', payments: 3, paid: 11800, refunds: 1000, disputes: 5500, net: 5300 }]);
    });

    test('only paid invoices with money in them count, and only refunds that were sent', () => {
        const r = revenue({
            invoices: [invoice({ amount_paid: 0 }), invoice({ status: 'open' }), invoice({ status: 'void' }), invoice({ paid: '2025-12-31T12:00:00Z' }), invoice()],
            refunds: [refund({ status: 'failed' }), refund({ status: 'canceled' }), refund({ status: 'requires_action' }), refund({ status: 'pending', pending_reason: 'insufficient_funds' }), refund({ status: 'pending', pending_reason: 'processing', amount: 150 }), refund({ status: 'pending', amount: 50 })],
        });
        expect(r.totals).toMatchObject([{ payments: 1, paid: 5500, refunds: 200, net: 5300 }]);
    });

    test('currencies are never added together', () => {
        const r = revenue({ invoices: [invoice(), invoice({ currency: 'cad', amount_paid: 7000 })], refunds: [refund({ currency: 'cad' })] });
        expect(r.totals.map((t) => [t.currency, t.paid, t.net])).toEqual([['cad', 7000, 6000], ['usd', 5500, 5500]]);
    });

    test('an unread refund or dispute list leaves no net figure', () => {
        expect(revenue({ invoices: [invoice()], refunds: null }).rows[0]).toMatchObject({ paid: 5500, refunds: null, disputes: 0, net: null });
        expect(revenue({ invoices: [invoice()], disputes: null }).totals[0]).toMatchObject({ disputes: null, net: null });
    });

    test('a capped list marks the oldest month it reached, those before it and the total', () => {
        const r = revenue({ invoices: [invoice({ paid: '2026-10-02T12:00:00Z' }), invoice({ paid: '2026-11-02T12:00:00Z' }), invoice()], cappedAt: [sec('2026-11-15T12:00:00Z')] });
        expect(r.rows.map((x) => [x.month, x.part])).toEqual([['2026-12', false], ['2026-11', true], ['2026-10', true]]);
        expect(r.totals[0].part).toBe(true);
    });

    test('invoices made by hand and ones paid outside Stripe are named', () => {
        const r = revenue({ invoices: [invoice(), invoice({ parent: null, amount_paid: 250_000 }), invoice({ amount_paid_off_stripe: 5500 })] });
        expect(r.byHand).toEqual([{ currency: 'usd', invoices: 1, amount: 250_000 }]);
        expect(r.outside).toBe(1);
    });

    test('no money at all is no rows', () => expect(revenue({})).toEqual({ rows: [], totals: [], byHand: [], outside: 0 }));
});

describe('what a dispute moved', () => {
    test('a won dispute gives the money back in the month it returned', () => {
        const d = dispute({ status: 'won', balance_transactions: [txn(-5500, '2026-09-20T12:00:00Z'), txn(5500, '2026-11-20T12:00:00Z')] });
        expect(disputeMoves(d).map((m) => m.amount)).toEqual([5500, -5500]);
        expect(revenue({ invoices: [invoice({ paid: '2026-09-01T12:00:00Z' })], disputes: [d] }).totals[0]).toMatchObject({ disputes: 0, net: 5500 });
    });
    test('an inquiry, and a dispute on a payment already refunded, take nothing', () => {
        expect(disputeMoves(dispute({ status: 'warning_needs_response' }))).toEqual([]);
        expect(disputeMoves(dispute({ status: 'needs_response', balance_transactions: [] }))).toEqual([]);
    });
    test('moved in another currency, the disputed amount stands in for each move, in the month of each', () => {
        const taken = txn(-4000, '2026-09-21T12:00:00Z', 'usd'), back = txn(3900, '2026-11-21T12:00:00Z', 'usd');
        const lost = dispute({ currency: 'cad', status: 'lost', balance_transactions: [taken] }), won = dispute({ currency: 'cad', status: 'won', balance_transactions: [taken, back] });
        expect(disputeMoves(lost)).toEqual([{ at: sec('2026-09-21T12:00:00Z'), amount: 5500 }]);
        expect(disputeMoves(won)).toEqual([{ at: sec('2026-09-21T12:00:00Z'), amount: 5500 }, { at: sec('2026-11-21T12:00:00Z'), amount: -5500 }]);
        expect(revenue({ disputes: [won] }).rows.map((r) => [r.month, r.disputes])).toEqual([['2026-12', 0], ['2026-11', -5500], ['2026-10', 0], ['2026-09', 5500]]);
    });
    test('with no list of moves the disputed amount counts on the day it opened, unless it was won', () => {
        for (const balance_transactions of [null, [null]]) {
            expect(disputeMoves(dispute({ status: 'lost', balance_transactions }))).toEqual([{ at: sec('2026-11-20T12:00:00Z'), amount: 5500 }]);
            expect(disputeMoves(dispute({ status: 'won', balance_transactions }))).toEqual([]);
        }
    });
});

describe('MRR', () => {
    test('yearly is a twelfth, rounded once at the end; quantity and longer intervals count', () => {
        expect(monthlyRecurring(Array.from({ length: 12 }, () => sub())).rows).toEqual([{ currency: 'usd', active: { subscriptions: 12, amount: 5500 }, pastDue: { subscriptions: 0, amount: 0 } }]);
        const quarterly = sub({}, { unit_amount: 3000, recurring: { interval: 'month', interval_count: 3, usage_type: 'licensed' } });
        quarterly.items.data[0].quantity = 2;
        expect(monthlyRecurring([quarterly]).rows[0].active.amount).toBe(2000);
    });
    test('past due is apart, trials and ended ones are out', () => {
        const month = { unit_amount: 800, recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } };
        expect(monthlyRecurring([sub({ pause_collection: { behavior: 'void' } }, month), sub({}, month)])).toMatchObject({ paused: 1, rows: [{ active: { subscriptions: 1 } }] });
        const r = monthlyRecurring([sub({}, month), sub({ status: 'past_due' }, month), sub({ status: 'trialing' }, month), sub({ status: 'canceled' }, month), sub({ status: 'unpaid' }, month)]);
        expect(r.rows).toEqual([{ currency: 'usd', active: { subscriptions: 1, amount: 800 }, pastDue: { subscriptions: 1, amount: 800 } }]);
    });
    test('what the figure leaves out or keeps in is counted', () => {
        const r = monthlyRecurring([sub({ cancel_at_period_end: true }), sub({ discounts: ['di_1'] }), sub({ metadata: {} }), sub({}, { unit_amount: null }), sub({}, { recurring: { interval: 'month', interval_count: 1, usage_type: 'metered' } })]);
        expect(r).toMatchObject({ ending: 1, discounted: 1, other: 1, unpriced: 2, rows: [{ active: { subscriptions: 3 } }] });
        expect(mrrNotes({ ...r, capped: true })).toHaveLength(5);
        expect(mrrNotes({ ...r, capped: false })[1]).toBe('1 active subscription is set to end and still counted.');
    });
});

const CHECK = { at: NOW - 60 * 60_000, paying: 12, started: 1, canceled: 0, handMade: 1, partial: false,
    paidNoAccess: [{ sub: 'sub_1A', customer: 'cus_1', why: 'active, no stored row' }], accessNoPayment: [{ sub: 'sub_2B', customer: null, why: 'canceled in Stripe' }] };

describe('the words', () => {
    test('amounts use Stripe\'s minor unit for the currency', () => {
        expect(amountText(123_456, 'usd')).toBe('$1,234.56');
        expect(amountText(-1000, 'usd')).toBe('-$10.00');
        expect(amountText(500, 'jpy')).toBe('¥500');
        expect(amountText(500, 'isk')).toMatch(/^ISK\s5$/);
        // two decimals in Stripe, none in Intl
        expect(amountText(17_500, 'huf')).toMatch(/^HUF\s175(\.00)?$/);
        expect(amountText(5000, 'kwd')).toMatch(/^KWD\s5\.000$/);
        expect(amountText(500, '??')).toBe('5.00 ??');
    });
    test('the month table names the month in progress, an incomplete one and what was not read', () => {
        const r = revenue({ invoices: [invoice(), invoice({ paid: '2026-11-02T12:00:00Z' })], refunds: null, cappedAt: [sec('2026-11-15T12:00:00Z')] });
        expect(revenueCells(r.rows, r.totals, '2026-12')).toEqual([
            ['Dec 2026 so far', 'USD', '1', '$55.00', 'not read', '0', 'not read'],
            ['Nov 2026 (incomplete)', 'USD', '1', '$55.00', 'not read', '0', 'not read'],
            ['Total (incomplete)', 'USD', '2', '$110.00', 'not read', '0', 'not read'],
        ]);
        expect(revenueNotes({ ...r, capped: ['invoices'], unread: ['The site\'s Stripe key isn\'t allowed to read refunds.'] }).join(' ')).toContain('No net figure is shown without it.');
        expect(revenueNotes({ ...r, capped: ['invoices'], unread: [] }).join(' ')).toContain('paid more than 90 days after it was made');
        expect(revenueNotes({ ...r, capped: ['refunds'], unread: [] }).join(' ')).not.toContain('90 days');
    });
    test('the stored check says when it ran, when it is late, short or failed', () => {
        expect(checkLine(null, NOW)).toContain('has not run yet');
        expect(checkLine(CHECK, NOW)).toBe('Last ran Dec 30, 9:00 AM ET. 12 subscriptions active or trialing, 1 customer with access granted by hand.');
        expect(checkLine({ ...CHECK, at: NOW - 27 * 3_600_000 }, NOW)).toContain('missed a day');
        expect(checkLine({ ...CHECK, partial: true }, NOW)).toContain('may be short');
        expect(checkLine({ ...CHECK, error: 'stripe GET subscriptions 500' }, NOW)).toContain('It could not finish: stripe GET subscriptions 500');
        expect(checkLine({ error: 'The stored result could not be read.' }, NOW)).toBe('The stored result could not be read.');
    });
    test('an empty list is only good news from a whole, finished check', () => {
        const none = { ...CHECK, paidNoAccess: [], accessNoPayment: [] };
        expect(checkEmpty(none)).toContain('Everyone who paid has access');
        expect(checkEmpty({ ...none, partial: true })).toBe('None in what was read.');
        expect(checkEmpty({ ...none, error: 'x' })).toBe('No result to show.');
        expect(checkRows({ ...CHECK, error: 'x' })).toEqual([]);
        expect(checkRows(CHECK).map((r) => r.cells[1])).toEqual([[{ label: 'paid, no access', cls: 'crit' }], [{ label: 'access, no payment', cls: 'warn' }]]);
    });
    test('only a subscription id becomes a link', () => {
        expect(stripeUrl('sub_1A', false)).toBe('https://dashboard.stripe.com/subscriptions/sub_1A');
        expect(stripeUrl('sub_1A', true)).toBe('https://dashboard.stripe.com/test/subscriptions/sub_1A');
        expect(stripeUrl('sub_1/../x', false)).toBeNull();
    });
});

describe('POST /admin/api/revenue', () => {
    let lists: Record<string, any>, calls: { url: URL; init: any }[];
    const call = (locals: any = OWNER, headers: Record<string, string> = {}) => POST({ request: new Request('https://gameonpaper.com/admin/api/revenue', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', ...headers } }), locals } as any) as Promise<Response>;
    let log: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        h.secrets = { STRIPE_SECRET_KEY: 'rk_live_x' };
        (memEnv as any).GOP_ADMIN = memKV();
        lists = { invoices: [invoice()], refunds: [refund()], disputes: [], 'subscriptions:active': [sub()], 'subscriptions:past_due': [] };
        calls = [];
        log = vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.stubGlobal('fetch', vi.fn(async (input: any, init: any) => {
            const url = new URL(String(input));
            calls.push({ url, init });
            const name = url.pathname.replace('/v1/', ''), key = name === 'subscriptions' ? `${name}:${url.searchParams.get('status')}` : name;
            const l = lists[key];
            return l instanceof Response ? l.clone() : Response.json(typeof l === 'function' ? l(url) : { object: 'list', data: l, has_more: false });
        }));
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); log.mockRestore(); delete (memEnv as any).GOP_ADMIN; });

    test('the owner only: never signed out, the shared login, a reviewer or the service account, and never cross-site', async () => {
        for (const locals of [{}, { adminAuthed: true }, { adminAuthed: true, adminUser: { ...OWNER.adminUser, role: 'reviewer' } }, { adminAuthed: true, adminUser: { user: 'svc:admin', name: 'x', role: 'service', source: 'basic' } }, { ...OWNER, adminAuthed: false }]) {
            const res = await call(locals);
            expect(res.status).toBe(403);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        }
        expect((await call(OWNER, { Origin: 'https://evil.example' })).status).toBe(403);
        expect(calls).toEqual([]);
    });

    test('GET requests only, with the window and the stored check, and no customer data in the answer', async () => {
        await (memEnv as any).GOP_ADMIN.put('ops:stripe-check', JSON.stringify(CHECK));
        const res = await call(), text = await res.text(), d = JSON.parse(text);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(calls.map((c) => c.init.method)).toEqual(Array(5).fill('GET'));
        const inv = calls.find((c) => c.url.pathname === '/v1/invoices')!.url.searchParams;
        expect(inv.get('status')).toBe('paid');
        // by the day they were made, so no date: one made long before the window can be paid inside it
        expect(inv.has('created[gte]')).toBe(false);
        expect(Number(calls.find((c) => c.url.pathname === '/v1/refunds')!.url.searchParams.get('created[gte]'))).toBe(sec('2026-01-01T00:00:00Z'));
        expect(d).toMatchObject({ ok: true, test: false, revenue: { capped: [], unread: [], totals: [{ paid: 5500, refunds: 1000, net: 4500 }] }, mrr: { capped: false, rows: [{ active: { subscriptions: 1, amount: 458 } }] }, check: CHECK });
        expect(text).not.toMatch(/example\.com|cus_NeZ|rk_live/);
    });

    test('no key: not set up, nothing asked of Stripe, and the stored check still answers', async () => {
        h.secrets = {};
        const d = await (await call()).json() as any;
        expect(d.revenue.error).toContain('STRIPE_SECRET_KEY secret is missing');
        expect(d.mrr.error).toBe(d.revenue.error);
        expect(d.check).toBeNull();
        expect(calls).toEqual([]);
    });

    test('a test key is said to be one', async () => {
        for (const k of ['sk_test_1', 'rk_test_1']) { h.secrets = { STRIPE_SECRET_KEY: k }; expect((await (await call()).json() as any).test).toBe(true); }
    });

    test('a refused refund read says so in our words, and neither it nor the log repeats Stripe\'s', async () => {
        lists.refunds = Response.json({ error: { message: "The provided key 'rk_live_***abc' does not have access for buyer@example.com" } }, { status: 403 });
        const text = await (await call()).text(), d = JSON.parse(text);
        expect(d.revenue.unread).toEqual(["The site's Stripe key isn't allowed to read refunds."]);
        expect(d.revenue.totals[0]).toMatchObject({ paid: 5500, refunds: null, net: null });
        expect(text + JSON.stringify(log.mock.calls)).not.toMatch(/rk_live|buyer@/);
        expect(log.mock.calls).toEqual([['revenue: refunds not read (403)']]);
    });

    test('one half failing leaves the other', async () => {
        lists.invoices = Response.json({}, { status: 500 });
        let d = await (await call()).json() as any;
        expect(d.revenue).toEqual({ error: 'Stripe answered 500 when asked for invoices.' });
        expect(d.mrr.rows).toHaveLength(1);
        lists.invoices = [invoice()];
        lists['subscriptions:past_due'] = Response.json({}, { status: 429 });
        d = await (await call()).json() as any;
        expect(d.mrr.error).toContain('limiting requests');
        expect(d.revenue.totals).toHaveLength(1);
    });

    test('every page is read up to the cap, and the cut is said', async () => {
        let page = 0;
        lists.invoices = () => ({ object: 'list', has_more: true, data: [invoice({ id: `in_p${++page}` })] });
        const d = await (await call()).json() as any;
        const asked = calls.filter((c) => c.url.pathname === '/v1/invoices');
        expect(asked).toHaveLength(REVENUE_PAGES.invoices);
        expect(asked[1].url.searchParams.get('starting_after')).toBe('in_p1');
        expect(d.revenue).toMatchObject({ capped: ['invoices'], totals: [{ payments: REVENUE_PAGES.invoices, part: true }] });
    });

    test('a store that cannot be read is an error, not "never ran"', async () => {
        (memEnv as any).GOP_ADMIN = { get: async () => { throw new Error('kv down'); } };
        expect((await (await call()).json() as any).check).toEqual({ error: 'The stored result could not be read.' });
        delete (memEnv as any).GOP_ADMIN;
        expect((await (await call()).json() as any).check).toEqual({ error: 'The admin store is not set up.' });
    });
});

test('the page: loading, the figures, one read per visit, and a failed reload that keeps them', async () => {
    const { window } = new JSDOM(`<button id="rev-reload"></button><span id="rev-state"></span><div id="rev-test" hidden></div><div id="rev-note" hidden></div>
        <div id="rev-tiles"></div><p id="rev-mrr-note"></p><table id="t-revenue"></table><p id="rev-month-note"></p><p id="rev-check-note"></p><table id="t-access"></table>`);
    vi.stubGlobal('document', window.document);
    const $ = (id: string) => window.document.getElementById(id)!;
    try {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        const r = monthlyRevenue({ invoices: [invoice()], refunds: [], disputes: [], cappedAt: [] }, NOW);
        const answer = { ok: true, test: true, revenue: { ...r, capped: [], unread: [] }, mrr: { ...monthlyRecurring([sub()]), capped: false },
            check: { ...CHECK, paidNoAccess: [{ sub: 'sub_1A', customer: 'cus_1', why: '<img src=x>' }] } };
        let answerNow!: (r: Response) => void;
        fetch.mockReturnValueOnce(new Promise((ok) => { answerNow = ok; }));
        const { refreshRevenue, wireRevenue } = await import('../src/utils/adminRevenueTab');
        wireRevenue();
        const first = refreshRevenue();
        expect($('rev-state').textContent).toBe('Reading Stripe…');
        expect(($('rev-reload') as HTMLButtonElement).disabled).toBe(true);
        answerNow(Response.json(answer));
        await first;
        expect(($('rev-reload') as HTMLButtonElement).disabled).toBe(false);
        expect($('rev-test').hidden).toBe(false);
        expect($('rev-note').hidden).toBe(true);
        expect($('rev-tiles').textContent).toContain('MRR$4.58');
        expect($('t-revenue').textContent).toContain('$55.00');
        expect($('t-revenue').querySelectorAll('td.num')).toHaveLength(10);
        expect($('t-access').querySelector('a')!.getAttribute('href')).toBe('https://dashboard.stripe.com/test/subscriptions/sub_1A');
        expect($('t-access').querySelector('img')).toBeNull();
        await refreshRevenue();
        expect(fetch).toHaveBeenCalledTimes(1);

        fetch.mockRejectedValueOnce(new Error('offline'));
        $('rev-reload').click();
        await vi.waitFor(() => expect($('rev-state').textContent).toBe('Showing the last figures read'));
        expect($('rev-note').textContent).toContain('Network error');
        expect($('t-revenue').textContent).toContain('$55.00');

        fetch.mockResolvedValueOnce(Response.json({ ...answer, revenue: { error: 'Stripe refused.' } }));
        $('rev-reload').click();
        await vi.waitFor(() => expect($('rev-note').textContent).toBe('Stripe refused.'));
        expect($('t-revenue').textContent).toContain('Not read.');
    } finally { vi.unstubAllGlobals(); window.close(); }
});
