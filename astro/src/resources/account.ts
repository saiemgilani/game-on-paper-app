// The self-serve account (lane G7): storage. The pure half is utils/account.ts.
//
//   bill:subs:<email>  {[sub id]: SubscriptionView}  each subscription's status, period end and scheduled cancel,
//                      written by the webhook from the reads it already makes; /account shows it

import { env } from 'cloudflare:workers';
import { cardView, INVOICE_CURSOR, invoiceRow, INVOICES_PER_PAGE, mergeViews, subscriptionView, type CardView, type InvoiceRow, type SubscriptionView } from '../utils/account';
import { subscriptionState } from '../utils/billing';
import { getSubscription, stripe, StripeError } from './billing';

const kv = (): KVNamespace => (env as any).SESSION;

export async function readSubscriptionViews(email: string): Promise<Record<string, SubscriptionView>> {
    return mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
}

/** What a view says, without when it was read. */
const content = (views: Record<string, SubscriptionView>) => JSON.stringify(Object.entries(views).map(([id, { at: _, ...v }]) => [id, v]).sort());

/** Store what `subs` (raw Stripe subscriptions of this address, read from `readAt` on) say, over what was stored.
 * Written only when what they say changed: one Checkout sends several events within a second, and KV takes one
 * write per key per second.
 * ponytail: read-modify-write without a lock, like the entitlement row; a write racing another (a webhook, or an
 * /account self-heal working from a KV copy up to 60 s old) can drop that one's view until the next event re-reads
 * it. A per-email Durable Object if that ever matters. */
export async function writeSubscriptionViews(email: string, subs: any[], readAt = Date.now()): Promise<void> {
    const fresh = Object.fromEntries(subs.filter((s) => typeof s?.id === 'string').map((s) => [s.id, subscriptionView(s, readAt)]));
    if (!Object.keys(fresh).length) return;
    const stored = mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
    const merged = mergeViews(stored, fresh);
    if (content(merged) !== content(stored)) await kv().put(`bill:subs:${email}`, JSON.stringify(merged));
}

/** Per-IP burst limit on pages that read Stripe for an anonymous visitor (/billing/success): the PRO_LOGIN_RATE
 * binding under its own key prefix, so it counts apart from sign-ins. true = don't call Stripe. Fails open. */
export async function stripeLookupLimited(headers: Headers): Promise<boolean> {
    try {
        const rate = (env as unknown as { PRO_LOGIN_RATE?: RateLimit }).PRO_LOGIN_RATE;
        return !!rate && !(await rate.limit({ key: `billing-success:${headers.get('cf-connecting-ip') ?? 'unknown'}` })).success;
    } catch { return false; }
}

/**
 * The views /account needs that the webhook hasn't stored (a plan bought before bill:subs existed, a webhook not in
 * yet): read from Stripe once and stored. The ids come from the address's own entitlement row, and a subscription
 * is kept only if it names this address (metadata.gop_email). A Stripe failure leaves them missing.
 */
export async function fillSubscriptionViews(email: string, have: Record<string, SubscriptionView>, ids: (string | undefined)[]): Promise<Record<string, SubscriptionView>> {
    const missing = [...new Set(ids.filter((id): id is string => !!id && /^sub_\w+$/.test(id) && !Object.hasOwn(have, id)))];
    if (!missing.length) return have;
    try {
        const readAt = Date.now();
        // one id Stripe no longer has (deleted, or another mode's) doesn't hide the others
        // ponytail: such an id is asked for again on each /account load; a "no status" marker if that ever costs
        const read = await Promise.allSettled(missing.map(getSubscription));
        for (const r of read) if (r.status === 'rejected') console.warn(`[account] a subscription status not read: ${(r.reason as Error)?.message}`);
        const subs = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : [])).filter((s) => subscriptionState(s).email === email);
        await writeSubscriptionViews(email, subs, readAt);
        return { ...have, ...Object.fromEntries(subs.map((s) => [s.id, subscriptionView(s, readAt)])) };
    } catch (err) {
        console.warn(`[account] subscription status not read: ${(err as Error).message}`);
        return have;
    }
}

// Billing history and the card on file: read live from Stripe for the customer stored for the signed-in address
// (pro:cust:<email>, written only by the webhook). Never a customer id from the request. The restricted key
// needs Invoices read, Customers read and PaymentMethods read.

/** Reads only shown on /account: a hung Stripe costs the page seconds, not the 15 s a write may wait. */
const DISPLAY_MS = 5_000;

/** One page of the customer's invoices, newest first; `after` = the last invoice id of the page before. A cursor
 * Stripe refuses (not this customer's, or gone) reads the first page instead. */
export async function listInvoices(customer: string, after?: string | null): Promise<{ rows: InvoiceRow[]; next: string | null; first: boolean }> {
    const params: Record<string, string> = { customer, limit: String(INVOICES_PER_PAGE) };
    const cursor = !!after && INVOICE_CURSOR.test(after);
    if (cursor) params.starting_after = after!;
    let page: any;
    try {
        page = await stripe('invoices', params, 'GET', DISPLAY_MS);
    } catch (err) {
        // only a refused cursor (400, 404): a rate limit or an outage is shown as one
        if (!cursor || !(err instanceof StripeError) || (err.status !== 400 && err.status !== 404)) throw err;
        return { ...(await listInvoices(customer, null)), first: true };
    }
    const data: any[] = Array.isArray(page?.data) ? page.data : [];
    // the cursor is the last invoice Stripe returned, a hidden draft included, so no page is skipped
    const last = data.length ? String(data[data.length - 1]?.id ?? '') : '';
    return { rows: data.map(invoiceRow).filter((r): r is InvoiceRow => r !== null), next: page?.has_more && INVOICE_CURSOR.test(last) ? last : null, first: !cursor };
}

/** The method Stripe charges, in Stripe's own order: a live subscription's default (where Checkout puts it), else
 * the customer's invoice default, else the newest card saved. The first default that exists wins, card or not. */
export async function defaultCard(customer: string): Promise<CardView | null> {
    // one DISPLAY_MS for all three reads, not each
    const until = Date.now() + DISPLAY_MS;
    const left = () => Math.max(1, until - Date.now());
    // Stripe's list leaves out canceled ones; a live one is preferred to an incomplete or paused one
    const subs = await stripe('subscriptions', { customer, limit: '10', 'expand[]': 'data.default_payment_method' }, 'GET', left());
    const all: any[] = Array.isArray(subs?.data) ? subs.data : [];
    const LIVE = ['active', 'trialing', 'past_due'];
    // ponytail: one method shown; two live subscriptions on two cards show the newest subscription's
    for (const s of [...all.filter((s) => LIVE.includes(s?.status)), ...all]) {
        if (s?.default_payment_method) return cardView(s.default_payment_method);
    }
    const c = await stripe(`customers/${encodeURIComponent(customer)}`, { 'expand[]': 'invoice_settings.default_payment_method' }, 'GET', left());
    if (c?.invoice_settings?.default_payment_method) return cardView(c.invoice_settings.default_payment_method);
    const pms = await stripe(`customers/${encodeURIComponent(customer)}/payment_methods`, { type: 'card', limit: '1' }, 'GET', left());
    return cardView(pms?.data?.[0]);
}
