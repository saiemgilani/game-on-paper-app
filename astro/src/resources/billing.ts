import { recordOrNull } from '../utils/record';
// Stripe billing for Plus and Pro: the I/O half (the Stripe API, KV, the Discord alert). The pure
// half is utils/billing.ts. No Stripe SDK: a few form-encoded calls over fetch, with the API version
// pinned so the shapes utils/billing.ts reads never move under it.
//
//   pro:cust:<email>   the buyer's Stripe customer id (the first completed checkout's, never replaced; the Portal reads it)
//   bill:evt:<id>      a webhook event already applied (30 days: Stripe retries for 3); its text is what was done,
//                      its KV metadata the Stripe customer and subscription it was about (/admin Customers tab)
//   bill:open:<email>  [checkout session ids] this buyer's open checkouts, expired on the next attempt
//   bill:hold:<sub id> Hold  why a refund or dispute ended this subscription's access (utils/billing.ts), kept until
//                      it lifts (a won dispute, a renewal paid after a refund); a lost dispute's until an appeal is
//                      won. Also the disputes closed in the merchant's favor. No TTL.
//
// Secrets: STRIPE_SECRET_KEY (a restricted key is enough: Checkout Sessions write, Customer Portal write,
// Subscriptions write and Customers write (an email change, resources/account.ts), Invoices read (also the invoice
// a refund or dispute paid, invoice_payments), Prices read, PaymentMethods read), STRIPE_WEBHOOK_SECRET. Until both are set the routes answer 503 or
// "unavailable" and nothing else changes.

import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { webhookUrl } from '../utils/feedback';
import { holdKept, holdReason, parseHold, type Hold, type SubscriptionState } from '../utils/billing';
import { redactAddresses } from './pro';

const STRIPE_API_VERSION = '2026-11-18.endive';
const API = 'https://api.stripe.com/v1/';

const kv = (): KVNamespace => env.SESSION;

/** A Stripe call that failed: `status` 0 = no answer (network, timeout). */
export class StripeError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

/** Both secrets: a Checkout without the webhook secret would charge and never grant. */
export function billingConfigured(): boolean {
    return !!getSecret('STRIPE_SECRET_KEY') && !!getSecret('STRIPE_WEBHOOK_SECRET');
}

/** The site every Stripe return URL names: fixed, never taken from the request. */
export function siteUrl(): string {
    const v = getSecret('BILLING_SITE_URL');
    return v && /^https:\/\/[a-z0-9.-]+$/i.test(v) ? v : 'https://gameonpaper.com';
}

/** One Stripe API call. `params` are flat form fields (`line_items[0][price]` style). */
export async function stripe(path: string, params: Record<string, string> = {}, method: 'GET' | 'POST' | 'DELETE' = 'POST', timeoutMs = 15_000): Promise<any> {
    const key = getSecret('STRIPE_SECRET_KEY');
    if (!key) throw new StripeError(503, 'STRIPE_SECRET_KEY unset');
    const body = new URLSearchParams(params).toString();
    const url = method === 'GET' && body ? `${API}${path}?${body}` : `${API}${path}`;
    let res: Response;
    try {
        res = await fetch(url, {
            method,
            headers: {
                Authorization: `Bearer ${key}`,
                'Stripe-Version': STRIPE_API_VERSION,
                ...(method !== 'GET' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
            },
            ...(method !== 'GET' && body ? { body } : {}),
            signal: AbortSignal.timeout(timeoutMs),
        });
    } catch (err) {
        throw new StripeError(0, `stripe ${method} ${path}: ${err}`);
    }
    const data: any = await res.json().catch(() => null);
    // Stripe's error message names the parameter, never the key; the key itself is never logged
    // an error message can echo the email it was given: addresses never reach the logs
    if (!res.ok) throw new StripeError(res.status, `stripe ${method} ${path} ${res.status}: ${redactAddresses(String(data?.error?.message ?? '')).slice(0, 200)}`);
    return data;
}

/** The active price for a lookup key, or null (not created in this mode yet). */
export async function priceFor(lookupKey: string): Promise<{ id: string } | null> {
    const found = await stripe('prices', { 'lookup_keys[]': lookupKey, active: 'true', limit: '1' }, 'GET');
    const p = found?.data?.[0];
    return p?.id ? { id: String(p.id) } : null;
}

export async function getSubscription(id: string): Promise<any> {
    // the latest invoice says whether the current period is paid yet (utils/billing.ts subscriptionState)
    return stripe(`subscriptions/${encodeURIComponent(id)}`, { 'expand[]': 'latest_invoice' }, 'GET');
}

/**
 * Every subscription this Worker's Checkout made for the address (metadata.gop_email), any status.
 * ponytail: Stripe's search index lags up to a minute, so a subscription created seconds ago may be missing;
 * the event's own subscription is always read directly. More than 20 for one address: the first 20.
 */
export async function subscriptionsFor(email: string): Promise<any[]> {
    const q = `metadata['gop_email']:'${email.replace(/[\\']/g, (c) => `\\${c}`)}'`;
    const all: any[] = [];
    // every page: a deletion cancels what this finds. ponytail: 10 pages of 100 is far past any one address; past it, throws
    for (let page: string | null = null, i = 0; i < 10; i++) {
        const found: any = await stripe('subscriptions/search', { query: q, limit: '100', ...(page ? { page } : {}) }, 'GET');
        if (Array.isArray(found?.data)) all.push(...found.data);
        page = found?.has_more === true && typeof found?.next_page === 'string' ? found.next_page : null;
        if (!page) return all;
    }
    throw new Error('subscriptions/search: more than 10 pages');
}

export async function subscriptionIdsFor(email: string): Promise<string[]> {
    return (await subscriptionsFor(email)).map((s: any) => String(s?.id ?? '')).filter(Boolean);
}

export async function readCustomer(email: string): Promise<string | null> {
    return email ? await kv().get(`pro:cust:${email}`) : null;
}

/** Store the address's Stripe customer once: the first purchase's. Anyone can buy for a typed address, so a
 * later buyer's customer (their card, their billing address) never replaces it behind the owner's Portal. */
export async function writeCustomer(email: string, customer: string): Promise<void> {
    if (!(await readCustomer(email))) await kv().put(`pro:cust:${email}`, customer);
}

export async function eventSeen(id: string): Promise<boolean> {
    return (await kv().get(`bill:evt:${id}`)) !== null;
}

/** `about`: the event's object. Its customer and subscription ids are kept as KV metadata, so /admin's Customers tab
 * lists one customer's events from the key listing without reading every value. */
export async function markEvent(id: string, detail: string, about?: Record<string, unknown> | null): Promise<void> {
    const ref = (value: unknown) => {
        const id = typeof value === 'string' ? value : recordOrNull(value)?.id;
        return typeof id === 'string' ? id : undefined;
    };
    const metadata = {
        c: about?.object === 'customer' ? ref(about) : ref(about?.customer),
        s: about?.object === 'subscription' ? ref(about) : ref(about?.subscription),
        at: Date.now(),
    };
    await kv().put(`bill:evt:${id}`, detail.slice(0, 200), { expirationTtl: 30 * 86_400, metadata });
}

export async function readHold(sub: string): Promise<Hold | null> {
    return parseHold(await kv().get(`bill:hold:${sub}`, 'json'));
}

/** Store `h` for `sub`; one that records nothing (no hold, no closed dispute) is deleted. */
export async function writeHold(sub: string, h: Hold | null): Promise<void> {
    if (holdKept(h)) await kv().put(`bill:hold:${sub}`, JSON.stringify(h));
    else await kv().delete(`bill:hold:${sub}`);
}

/** `states` with each subscription's hold read in (`fresh` = holds just written, used over a cached KV read). Every
 * caller that applies subscription states to a row goes through here, so nothing re-grants a held one.
 * ponytail: KV reads are cached up to ~60 s per location and there is no compare-and-set. An event handled elsewhere
 * within a minute of a hold change can act on the hold as it was: read none and re-grant (the next event about that
 * subscription ends it again), or rewrite it from the stale copy and drop the change (a dispute opened, then a renewal's
 * refund lift within the minute, loses the dispute; two disputes opening together keep one). Rare; a
 * per-subscription Durable Object if it bites. */
export async function withHolds(states: SubscriptionState[], fresh: Record<string, Hold | null> = {}): Promise<SubscriptionState[]> {
    return Promise.all(states.map(async (s) => ({
        ...s, hold: holdReason(Object.hasOwn(fresh, s.id) ? fresh[s.id] : (s.id ? await readHold(s.id) : null)),
    })));
}

/** The invoice a PaymentIntent paid (lines included), or null: not an invoice payment. Charges carry no invoice since
 * API 2025-03-31; the invoice payment links the two. */
export async function invoiceForPayment(paymentIntent: string): Promise<Record<string, unknown> | null> {
    const found = await stripe('invoice_payments', {
        'payment[type]': 'payment_intent', 'payment[payment_intent]': paymentIntent, 'expand[]': 'data.invoice', limit: '1',
    }, 'GET');
    return recordOrNull(found?.data?.[0]?.invoice);
}

export async function readOpenCheckouts(email: string): Promise<string[]> {
    const raw = await kv().get(`bill:open:${email}`, 'json');
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === 'string').slice(-10) : [];
}

export async function writeOpenCheckouts(email: string, ids: string[]): Promise<void> {
    if (ids.length) await kv().put(`bill:open:${email}`, JSON.stringify(ids.slice(-10)), { expirationTtl: 2 * 86_400 });
    else await kv().delete(`bill:open:${email}`);
}

/**
 * Expire this buyer's earlier open checkouts, so a tab left open can't be paid as well (a second
 * subscription). 'paid' = one of them was already paid (its webhook may not have landed yet); 'unconfirmed' =
 * Stripe couldn't say whether one is still payable (kept for next time; no new checkout until then).
 */
export async function expireOpenCheckouts(email: string): Promise<'paid' | 'unconfirmed' | 'clear'> {
    let paid = false;
    const left: string[] = [];
    for (const id of await readOpenCheckouts(email)) {
        try {
            const s = await stripe(`checkout/sessions/${encodeURIComponent(id)}`, {}, 'GET');
            // kept until its webhook removes it, so every click before then is still told it's paid
            if (s?.status === 'complete') { paid = true; left.push(id); }
            else if (s?.status === 'open') await stripe(`checkout/sessions/${encodeURIComponent(id)}/expire`);
        } catch (err) {
            // still payable, as far as we know: kept, and tried again next time
            if (!(err instanceof StripeError && err.status === 404)) left.push(id);
            console.warn(`[billing] checkout ${id} not expired: ${(err as Error).message}`);
        }
    }
    // ponytail: read-modify-write without a lock; two checkouts in the same second can each miss the other's id
    await writeOpenCheckouts(email, left);
    return paid ? 'paid' : left.length ? 'unconfirmed' : 'clear';
}

/** Statuses the buyer manages in the Portal (pay, change plan, cancel) instead of buying a second plan. */
const LIVE = new Set(['active', 'trialing', 'past_due', 'incomplete']);

/**
 * Whether the Stripe customer has a live subscription. Asked of Stripe, not KV, so a payment whose webhook
 * hasn't arrived yet still counts. An ended one (canceled, unpaid, paused) doesn't: buying again is the way
 * back. More than a page of subscriptions fails closed.
 */
export async function hasLiveSubscription(customer: string): Promise<boolean> {
    const found = await stripe('subscriptions', { customer, status: 'all', limit: '20' }, 'GET');
    if (found?.has_more) return true;
    return (found?.data ?? []).some((s: any) => LIVE.has(s?.status));
}

/**
 * One line to the billing alerts' Discord webhook: a forum post, or a plain message when the webhook isn't on a forum.
 * Mentions are never parsed. The alerts carry Stripe customer ids and dashboard links, so they go to a private ops
 * channel (DISCORD_BILLING_WEBHOOK_URL, owner 2026-12-15, ACC-2026-0176) and never to the #gop-inbox feedback forum:
 * unset or not a Discord webhook URL, nothing is posted ('unset', logged; the access changes still apply, and the 09:00
 * UTC Stripe check still reports mismatches). 'failed' = try again (the webhook answers 503 so Stripe retries); 'unset'
 * and 'refused' (Discord's final 4xx, such as a deleted webhook) are logged, and retrying can't help.
 */
export async function alertDiscord(title: string, text: string): Promise<'sent' | 'unset' | 'refused' | 'failed'> {
    const hook = webhookUrl(getSecret('DISCORD_BILLING_WEBHOOK_URL'));
    if (!hook) {
        const why = getSecret('DISCORD_BILLING_WEBHOOK_URL') ? 'is not a Discord webhook URL' : 'is unset';
        console.error(`[billing] DISCORD_BILLING_WEBHOOK_URL ${why}: "${title}" not posted`);
        return 'unset';
    }
    const post = async (forum: boolean) => fetch(`${hook}?wait=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            content: (forum ? text : `**${title}**\n${text}`).slice(0, 2000),
            allowed_mentions: { parse: [] },
            ...(forum ? { thread_name: title.slice(0, 100) } : {}),
        }),
        signal: AbortSignal.timeout(10_000),
    });
    try {
        let res = await post(true);
        // 220003: not a forum channel, so a thread_name is refused; send a plain message
        if (res.status === 400 && /220003/.test(await res.clone().text())) res = await post(false);
        if (res.ok) return 'sent';
        console.error(`[billing] Discord ${res.status} for "${title}"`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) return 'refused';
    } catch (err) {
        // the name only: a fetch error's message can carry the URL, and the webhook's token is in it
        console.error(`[billing] Discord unreachable (${(err as Error)?.name ?? 'error'}) for "${title}"`);
    }
    return 'failed';
}
