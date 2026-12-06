// The self-serve account (lane G7): storage. The pure half is utils/account.ts.
//
//   bill:subs:<email>  {[sub id]: SubscriptionView}  each subscription's status, period end and scheduled cancel,
//                      written by the webhook from the reads it already makes; /account shows it
//   pro:acct:<email>   AccountRecord                 display name, and the date each sign-in method last signed in
//   pro:chg:<hex>      {from, to, started?}, 15 min   an email change waiting on the link mailed to the new address
//   pro:chgn:<email>:<day>  count, 2 days            change links sent today (claimChangeSend)

import { env } from 'cloudflare:workers';
import {
    cardView, INVOICE_CURSOR, invoiceRow, INVOICES_PER_PAGE, mergeEntitlementRows, mergeViews, parseAccount, subscriptionView,
    type AccountRecord, type CardView, type InvoiceRow, type SubscriptionView,
} from '../utils/account';
import { entitlementParts } from '../utils/entitlements';
import { SAVED_TEAM_LEAGUES } from '../utils/plus';
import { PRO_TOKEN_TTL_S } from '../utils/pro';
import { applySubscriptions, subscriptionState } from '../utils/billing';
import { expireOpenCheckouts, getSubscription, stripe, StripeError, subscriptionsFor } from './billing';
import { sendEmail, sha256Hex, signOutEverywhere, updateEntitlement } from './pro';

const kv = (): KVNamespace => (env as any).SESSION;
const bucket = (): R2Bucket | undefined => (env as any).PRO_BUCKET;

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

export async function readAccount(email: string): Promise<AccountRecord> {
    return parseAccount(await kv().get(`pro:acct:${email}`, 'json'));
}

/** `patch` laid over the stored record (providers merged); written only when it changes.
 * ponytail: read-modify-write, so a name saved and a sign-in recorded in the same moment can lose one of the two
 * (KV has no compare-and-swap); both are cosmetic and the next save or sign-in restores it. */
export async function writeAccount(email: string, patch: AccountRecord): Promise<void> {
    const cur = await readAccount(email);
    const next = parseAccount({ ...cur, ...patch, providers: { ...cur.providers, ...patch.providers } });
    if (JSON.stringify(next) !== JSON.stringify(cur)) await kv().put(`pro:acct:${email}`, JSON.stringify(next));
}

/** Note the day `provider` signed this address in (shown on /account). Never fails a sign-in. */
export async function recordSignIn(email: string, provider: 'email' | 'google', now = new Date()): Promise<void> {
    try {
        await writeAccount(email, { providers: { [provider]: now.toISOString().slice(0, 10) } });
    } catch (err) {
        console.warn(`[account] sign-in method not recorded: ${(err as Error).message}`);
    }
}

/** An email change waiting on the new address: a 256-bit token, live as long as a sign-in link. */
export async function startEmailChange(from: string, to: string): Promise<string> {
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await kv().put(`pro:chg:${token}`, JSON.stringify({ from, to }), { expirationTtl: PRO_TOKEN_TTL_S });
    return token;
}

/** At most this many change links a day per account, apart from the sign-in links' per-address cooldown. */
export const CHANGE_SENDS_PER_DAY = 3;
/** How long a started change can be finished by its link (a failure part-way may need Stripe back). */
const STARTED_TTL_S = 7 * 86_400;

/** Count one change link for `email` today; false past the cap. Fails closed. R2's create-only put makes each of
 * the day's slots claimable once, wherever the requests run; KV (dev, no bucket) can let a burst through. */
export async function claimChangeSend(email: string, now = new Date()): Promise<boolean> {
    const day = now.toISOString().slice(0, 10);
    try {
        const b = bucket();
        if (b) {
            const h = await sha256Hex(email);
            for (let i = 0; i < CHANGE_SENDS_PER_DAY; i++) if (await b.put(`chg/n/${h}/${day}/${i}.json`, '{}', { onlyIf: { etagDoesNotMatch: '*' } })) return true;
            return false;
        }
        const key = `pro:chgn:${email}:${day}`;
        const n = Number(await kv().get(key)) || 0;
        if (n >= CHANGE_SENDS_PER_DAY) return false;
        await kv().put(key, String(n + 1), { expirationTtl: 2 * 86_400 });
        return true;
    } catch { return false; }
}

/** The KV rows kept under an address, copied to the new one when it changes (the entitlement row is merged; open
 * checkouts, bill:open, are expired instead). */
const ROWS = (e: string) => [`pro:cust:${e}`, `bill:subs:${e}`, `pro:acct:${e}`, `pro:board:${e}`, `pro:filters:${e}`,
    ...SAVED_TEAM_LEAGUES.map((lg) => `plus:teams:${e}:${lg}`)];
/** The download and export counters (R2, keyed by a hash of the address): moved too, so a new address is no new quota. */
const QUOTAS = async (e: string) => { const h = await sha256Hex(e); return [`quota/dl/${h}.json`, `quota/plus/${h}.json`]; };
const ENDED = new Set(['canceled', 'incomplete_expired']);
const lockKey = async (from: string) => `chg/lock/${await sha256Hex(from)}.json`;

/**
 * One change at a time per address, old or new: an R2 create-only lock naming the change's token, taken on both
 * addresses when it starts and dropped when it finishes. 'mine': this change holds it (a retry); 'new': just taken; 'busy': another
 * change holds it and its token is still live (its link finishes it). A lock whose token is gone is taken over.
 * No bucket (dev): always 'new'.
 */
async function lockChange(address: string, token: string): Promise<'mine' | 'new' | 'busy'> {
    const b = bucket();
    if (!b) return 'new';
    const k = await lockKey(address);
    for (let i = 0; i < 2; i++) {
        if (await b.put(k, token, { onlyIf: { etagDoesNotMatch: '*' } })) return 'new';
        const cur = await b.get(k);
        if (!cur) continue;
        const held = await cur.text();
        if (held === token) return 'mine';
        if ((await kv().get(`pro:chg:${held}`)) !== null) return 'busy';
        if (await b.put(k, token, { onlyIf: { etagMatches: cur.etag } })) return 'new';
    }
    return 'busy';
}

export type EmailChange = { result: 'done'; to: string } | { result: 'expired' | 'elsewhere' | 'taken' | 'failed' | 'busy' };

/**
 * Finish an email change. The link proves the new address, and `signedIn` (the cookie) must be the old one.
 * 1. The first click takes the old address's lock (one change at a time), checks that the new address holds no
 *    plan or Stripe customer of its own, and marks the change started (7 days), so a retry finishes it rather than
 *    finding the new address taken by its own first half.
 * 2. Stripe: each live subscription still naming the old address (from its row and from Stripe's search; on a
 *    retry, ones already naming the new one too) gets metadata.gop_email = the new address (every webhook keys
 *    on it), and each of their customers gets its email (receipts).
 * 3. KV: the old plan row is merged under whatever the new address holds by now, then each moved subscription's
 *    fresh state is applied over it, as the webhook does. Other rows are copied where the new address has none,
 *    and the R2 counters move.
 * 4. The old address's rows go, last, the lock is dropped, and the old address gets a notice.
 * A failure part-way answers 'failed', and the same link finishes it.
 * ponytail: KV has no compare-and-swap. A webhook that reads the new row stale and writes after step 3 drops the
 * old row's parts no subscription carries (a Program, add-ons); a Durable Object if that is ever seen.
 */
export async function finishEmailChange(token: string, signedIn: string | null): Promise<EmailChange> {
    if (!/^[0-9a-f]{64}$/.test(token)) return { result: 'expired' };
    try {
        return await moveAccount(token, signedIn);
    } catch (err) {
        console.warn(`[account] email change: ${(err as Error)?.name ?? 'error'}`);
        return { result: 'failed' };
    }
}

async function moveAccount(token: string, signedIn: string | null): Promise<EmailChange> {
    const key = `pro:chg:${token}`;
    const t = await kv().get(key, 'json') as { from?: unknown; to?: unknown; started?: unknown } | null;
    if (!t || typeof t.from !== 'string' || typeof t.to !== 'string') return { result: 'expired' };
    if (t.from !== signedIn) return { result: 'elsewhere' };
    const { from, to } = t;
    // a started change, by its record or (when KV reads stale) by holding the lock
    const lock = t.started === true ? 'mine' : await lockChange(from, token);
    if (lock === 'busy') return { result: 'busy' };
    // the locks this change holds (a started one took both)
    const held = lock === 'mine' ? [from, to] : [from];
    const release = async () => { const b = bucket(); if (b) await b.delete(await Promise.all(held.map(lockKey))); };
    if (lock === 'new') {
        // two accounts moving to one address at once would mix their rows there
        if ((await lockChange(to, token)) === 'busy') { await release(); return { result: 'busy' }; }
        held.push(to);
    }
    const oldEnt = await kv().get(`pro:ent:${from}`, 'json');
    const old = await Promise.all(ROWS(from).map((k) => kv().get(k)));
    let subs: any[];
    try {
        const parts = entitlementParts(oldEnt);
        // the row's own (search lags up to a minute) and the search's (a second purchase, a part past its grace)
        const ids = new Set([parts.pro?.sub, parts.plus?.sub].filter((s): s is string => !!s && /^sub_\w+$/.test(s)));
        // on a retry, also the ones the first try already moved (search lists those under the new address now)
        for (const who of lock === 'mine' ? [from, to] : [from]) {
            for (const s of await subscriptionsFor(who)) if (typeof s?.id === 'string' && !ENDED.has(s?.status)) ids.add(s.id);
        }
        // read fresh: the states applied below; a stale row's ended subscription is left alone, and so is one that
        // names another address by now (another change finished, and search still lists it under the old one)
        const mine = (s: any) => { const e = subscriptionState(s).email; return e === from || (lock === 'mine' && e === to); };
        subs = (await Promise.all([...ids].map(getSubscription))).filter((s) => !ENDED.has(s?.status) && mine(s));
    } catch (err) {
        console.warn(`[account] email change: subscriptions not read (${err instanceof StripeError ? err.status : 'error'})`);
        return { result: 'failed' };
    }
    if (lock === 'new') {
        // the new address's own plan (a lapsed row doesn't count), customer, or a subscription whose webhook hasn't landed
        const toParts = entitlementParts(await kv().get(`pro:ent:${to}`, 'json'));
        const taken = toParts.pro || toParts.plus || (await kv().get(`pro:cust:${to}`)) !== null
            || (await subscriptionsFor(to)).some((s) => !ENDED.has(s?.status));
        if (taken) { await release(); return { result: 'taken' }; }
        // nothing left to move: another change from this address already finished
        if (oldEnt === null && old.every((v) => v === null) && !subs.length) { await release(); return { result: 'expired' }; }
        await kv().put(key, JSON.stringify({ from, to, started: true }), { expirationTtl: STARTED_TTL_S });
    }
    // an open Checkout tab of the old address, paid after the move, would grant the old address: expired first; one
    // paid whose webhook hasn't landed yet (or Stripe unsure) waits, and the retry moves what it made
    if ((await expireOpenCheckouts(from)) !== 'clear') return { result: 'failed' };
    try {
        for (const s of subs) if (s?.metadata?.gop_email !== to) await stripe(`subscriptions/${encodeURIComponent(s.id)}`, { 'metadata[gop_email]': to });
        // every customer a moved subscription bills (a signed-out purchase made its own), and the stored one
        const customers = new Set([old[0], ...subs.map((s) => s?.customer)].filter((c): c is string => typeof c === 'string' && /^cus_\w+$/.test(c)));
        for (const c of customers) await stripe(`customers/${encodeURIComponent(c)}`, { email: to });
    } catch (err) {
        const status = err instanceof StripeError ? err.status : 'error';
        // 401/403: the restricted key lacks Subscriptions or Customers write, a setup gap a retry won't fix
        if (status === 401 || status === 403) console.error(`[account] email change: Stripe refused the key (${status})`);
        else console.warn(`[account] email change: Stripe not updated (${status})`);
        return { result: 'failed' };
    }
    try {
        const states = subs.map(subscriptionState);
        await updateEntitlement(to, (cur) => {
            const merged = mergeEntitlementRows(cur, oldEnt);
            const r = applySubscriptions(merged, states);
            return r.changed ? r.row : merged;
        });
        // the views are written fresh below when anything moved: copying them too would put the key twice in a second
        const copy = (k: string) => !(subs.length && k.startsWith('bill:subs:'));
        const cur = await Promise.all(ROWS(to).map((k) => kv().get(k)));
        await Promise.all(ROWS(to).map((k, i) => (copy(k) && old[i] !== null && cur[i] === null ? kv().put(k, old[i]!) : null)));
        if (subs.length) await writeSubscriptionViews(to, subs);
        const b = bucket();
        if (b) {
            const [src, dst] = [await QUOTAS(from), await QUOTAS(to)];
            // the old address's count wins: the new one can't have downloaded since (it has no cookie until this ends),
            // and a lapsed account's leftover counter is no allowance
            for (const [i, k] of src.entries()) {
                const o = await b.get(k);
                if (o) await b.put(dst[i], await o.text());
            }
            await b.delete(src);
        }
        // the old address's cookies, before its rows go: a refused write fails here with nothing at `from` removed yet,
        // and the same link retries it
        await signOutEverywhere(from);
        await Promise.all([`pro:ent:${from}`, ...ROWS(from)].map((k) => kv().delete(k)));
        await release();
    } catch (err) {
        console.warn(`[account] email change: rows not moved (${(err as Error)?.name ?? 'error'})`);
        return { result: 'failed' };
    }
    // the token's TTL clears it if this delete is refused (one write per key per second)
    await kv().delete(key).catch(() => {});
    await sendEmail({
        to: from,
        subject: 'Your Game on Paper account moved',
        text: `Your Game on Paper account now uses ${to}. Sign in with that address from now on; your plan and receipts moved with it.\n\nIf you didn't make this change, reply to this email.`,
    }).catch(() => false);
    return { result: 'done', to };
}
