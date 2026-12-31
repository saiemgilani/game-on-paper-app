// What the admin Revenue tab shows (pages/admin/api/revenue.ts, the owner only): a year of money by month and the
// monthly recurring revenue, read from Stripe now, and the daily Stripe check's stored result (resources/dailyDigest.ts).
// It only reads: GET requests to Stripe with the site's own key and one KV read. Nothing is kept, and a log line names
// the list and the HTTP status, never Stripe's message, an address or an id.
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { STRIPE_CHECK_KEY, type StripeCheck } from './dailyDigest';
import { stripe, StripeError } from './billing';
import { monthlyRecurring, monthlyRevenue, monthsTo, type MrrResult, type RevenueInput } from '../utils/revenue';

/** Pages of 100 read from each list. A list with more is cut there, and the tab says so. */
export const REVENUE_PAGES = { invoices: 10, refunds: 5, disputes: 3, subscriptions: 10 } as const;
type List = keyof typeof REVENUE_PAGES;
/** When the invoice list is cut: how long after the oldest one read an unread invoice may still have been paid. */
const PAID_LATE_S = 90 * 86_400;

export type RevenueAnswer = {
    ok: true;
    /** the key is a test-mode key, so no figure is real money */
    test: boolean;
    revenue: (ReturnType<typeof monthlyRevenue> & { capped: List[]; unread: string[] }) | { error: string };
    mrr: (MrrResult & { capped: boolean }) | { error: string };
    /** null: the check has not run yet */
    check: StripeCheck | null | { error: string };
};

type Pages = { data: any[]; more: boolean };

/** Stripe's list at `path`, newest first, up to the cap; `more` when the cap left some out. */
async function pages(path: List, params: Record<string, string>): Promise<Pages> {
    const data: any[] = [];
    let after = '';
    for (let i = 0; i < REVENUE_PAGES[path]; i++) {
        const d = await stripe(path, { ...params, limit: '100', ...(after ? { starting_after: after } : {}) }, 'GET');
        if (!Array.isArray(d?.data)) throw new StripeError(502, 'not a list');
        data.push(...d.data);
        after = d.data.at(-1)?.id ?? '';
        if (d.has_more !== true || !after) return { data, more: false };
    }
    return { data, more: true };
}

/** Why a list could not be read, in our words: Stripe's own message can name the key or an address. */
function reason(what: List, err: unknown): string {
    const status = err instanceof StripeError ? err.status : -1;
    console.error(`revenue: ${what} not read (${status})`);
    if (status === 401) return 'Stripe refused the site\'s key.';
    if (status === 403) return `The site's Stripe key isn't allowed to read ${what}.`;
    if (status === 429) return 'Stripe is limiting requests. Try again in a minute.';
    if (status === 0) return `Stripe did not answer when asked for ${what}.`;
    return status > 0 ? `Stripe answered ${status} when asked for ${what}.` : `The ${what} could not be read.`;
}

const read = (path: List, params: Record<string, string>): Promise<Pages | { error: string }> =>
    pages(path, params).catch((err) => ({ error: reason(path, err) }));

async function storedCheck(): Promise<RevenueAnswer['check']> {
    const kv = (env as any).GOP_ADMIN as KVNamespace | undefined;
    if (!kv) return { error: 'The admin store is not set up.' };
    return kv.get<StripeCheck>(STRIPE_CHECK_KEY, 'json').catch(() => ({ error: 'The stored result could not be read.' }));
}

export async function readRevenue(now = Date.now()): Promise<RevenueAnswer> {
    const key = getSecret('STRIPE_SECRET_KEY') ?? '';
    const test = /^[a-z]+_test_/.test(key);
    if (!key) {
        const error = 'Not set up: the STRIPE_SECRET_KEY secret is missing.';
        return { ok: true, test: false, revenue: { error }, mrr: { error }, check: await storedCheck() };
    }
    // the window's first month begins in Eastern time, after this
    const from = Date.parse(`${monthsTo(now)[0]}-01T00:00:00Z`) / 1000;
    const [invoices, refunds, disputes, active, pastDue, check] = await Promise.all([
        // no date: an invoice is listed by the day it was made and can be paid long after
        read('invoices', { status: 'paid' }),
        read('refunds', { 'created[gte]': String(from) }),
        // no date: a dispute can take or return money months after it opens
        read('disputes', {}),
        read('subscriptions', { status: 'active' }),
        read('subscriptions', { status: 'past_due' }),
        storedCheck(),
    ]);

    let revenue: RevenueAnswer['revenue'];
    if ('error' in invoices) revenue = { error: invoices.error };
    else {
        const lists: [List, Pages | { error: string }][] = [['invoices', invoices], ['refunds', refunds], ['disputes', disputes]];
        const capped = lists.filter(([, l]) => 'more' in l && l.more) as [List, Pages][];
        const input: RevenueInput = {
            invoices: invoices.data,
            refunds: 'error' in refunds ? null : refunds.data,
            disputes: 'error' in disputes ? null : disputes.data,
            // an unread invoice is taken as paid within PAID_LATE_S of the day it was made (the page says so), and an unread dispute can move money in any month
            cappedAt: capped.map(([n, l]) => (n === 'disputes' ? now / 1000 : l.data.at(-1).created + (n === 'invoices' ? PAID_LATE_S : 0))),
        };
        revenue = {
            ...monthlyRevenue(input, now),
            capped: capped.map(([n]) => n),
            unread: [refunds, disputes].flatMap((l) => ('error' in l ? [l.error] : [])),
        };
    }
    const mrr: RevenueAnswer['mrr'] = 'error' in active ? active : 'error' in pastDue ? pastDue
        : { ...monthlyRecurring([...active.data, ...pastDue.data]), capped: active.more || pastDue.more };
    return { ok: true, test, revenue, mrr, check };
}
