// The self-serve account (lane G7): storage. The pure half is utils/account.ts.
//
//   bill:subs:<email>  {[sub id]: SubscriptionView}  each subscription's status, period end and scheduled cancel,
//                      written by the webhook from the reads it already makes; /account shows it
//   pro:acct:<email>   AccountRecord                 display name, and the date each sign-in method last signed in
//   pro:chg:<hex>      {from, to, started?}, 15 min   an email change waiting on the link mailed to the new address
//   pro:chgn:<email>:<day>  count, 2 days            account links mailed today: change, delete (claimChangeSend)
//   pro:noplan:<email> ISO time                     when the clean-up first saw the address with no record of a plan (accountCleanup.ts)
//   pro:del:<hex>      {email, subs?}, 15 min        a deletion waiting on the link mailed to the address; 7 days once
//                      started (subs: the ids it cancels, also in R2 del/<sha256(token)>.json, read strongly)

import { isRecord, recordOrNull } from '../utils/record';
import { EntitlementBusy, verifiedHold, withEntitlementWrites, type EntitlementWrites } from './entitlementWrites';
import { env } from 'cloudflare:workers';
import {
    cardView, INVOICE_CURSOR, invoiceRow, INVOICES_PER_PAGE, mergeEntitlementRows, mergeViews, parseAccount, subscriptionView,
    type AccountRecord, type CardView, type InvoiceRow, type SubscriptionView,
} from '../utils/account';
import { entitlementParts } from '../utils/entitlements';
import { SAVED_TEAM_LEAGUES } from '../utils/plus';
import { STAR_LEAGUES } from '../utils/starredPlayers';
import { isEmail, PRO_TOKEN_TTL_S } from '../utils/pro';
import { applySubscriptions, subscriptionState } from '../utils/billing';
import { expireOpenCheckouts, getSubscription, stripe, StripeError, subscriptionsFor, withHolds } from './billing';
import { forgetSignIns } from './signinLog';
import { forgetPlusViewer, readDownloadUsage, sendEmail, sha256Hex, signOutEverywhere, updateEntitlement } from './pro';
import { readExportUsage } from './plus';
import { readAlerts } from './followAlerts';
import { alertsKey } from '../utils/followAlerts';

const kv = (): KVNamespace => env.SESSION;
const bucket = (): R2Bucket | undefined => env.PRO_BUCKET;

export async function readSubscriptionViews(email: string): Promise<Record<string, SubscriptionView>> {
    return mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
}

/** What a view says, without when it was read. */
const content = (views: Record<string, SubscriptionView>) => JSON.stringify(Object.entries(views).map(([id, { at: _, ...v }]) => [id, v]).sort());

/** Store what `subs` (raw Stripe subscriptions of this address, read from `readAt` on) say, over what was stored.
 * Written only when what they say changed: one Checkout sends several events within a second, and KV takes one
 * write per key per second.
 * ponytail: read-modify-write without a lock on self-heal; a write racing another (a webhook, or an
 * /account self-heal working from a KV copy up to 60 s old) can drop that one's view until the next event re-reads
 * it. A per-email Durable Object if that ever matters. */
export async function writeSubscriptionViews(email: string, subs: readonly unknown[], readAt = Date.now()): Promise<void> {
    const fresh = Object.fromEntries(subs.filter(isRecord).filter((s) => typeof s.id === 'string').map((s) => [s.id, subscriptionView(s, readAt)]));
    if (!Object.keys(fresh).length) return;
    const stored = mergeViews(await kv().get(`bill:subs:${email}`, 'json'), {});
    const merged = mergeViews(stored, fresh);
    if (content(merged) !== content(stored)) await kv().put(`bill:subs:${email}`, JSON.stringify(merged));
}

/** Per-IP burst limit on pages that read Stripe for an anonymous visitor (/billing/success): the PRO_LOGIN_RATE
 * binding under its own key prefix, so it counts apart from sign-ins. true = don't call Stripe. Fails open. */
export async function stripeLookupLimited(headers: Headers, prefix = 'billing-success', failClosed = false): Promise<boolean> {
    // no binding (dev) is no limit; a binding that throws is limited when `failClosed`
    try {
        const rate = (env as unknown as { PRO_LOGIN_RATE?: RateLimit }).PRO_LOGIN_RATE;
        return !!rate && !(await rate.limit({ key: `${prefix}:${headers.get('cf-connecting-ip') ?? 'unknown'}` })).success;
    } catch { return failClosed; }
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
        for (const r of read) if (r.status === 'rejected') console.warn('[account] subscription status not read');
        const subs = read.flatMap((r, i) => r.status === 'fulfilled' && r.value?.id === missing[i]
            && subscriptionState(r.value).email === email ? [r.value] : []);
        await writeSubscriptionViews(email, subs, readAt);
        return { ...have, ...Object.fromEntries(subs.map((s) => [s.id, subscriptionView(s, readAt)])) };
    } catch {
        console.warn('[account] subscription status not read');
        return have;
    }
}

// Billing history and the card on file: read live from Stripe for the customer stored for the signed-in address
// (pro:cust:<email>, written only by the webhook). Never a customer id from the request. The restricted key
// needs Invoices read, Customers read and PaymentMethods read.

/** Reads only shown on /account: a hung Stripe costs the page seconds, not the 15 s a write may wait. */
const DISPLAY_MS = 5_000;

// Stripe may expand a customer reference. A conflicting reference cannot be displayed or exported.
function checkCustomer(value: unknown, expected: string) {
    if (value === undefined) return;
    if (recordOrNull(value)?.deleted) throw new Error('Billing customer unavailable');
    const id = typeof value === 'string' ? value : recordOrNull(value)?.id;
    if (id !== expected) throw new Error('Billing customer mismatch');
}

/** One page of the customer's invoices, newest first; `after` = the last invoice id of the page before. A cursor
 * Stripe refuses (not this customer's, or gone) reads the first page instead. */
export async function listInvoices(customer: string, after?: string | null, history?: Set<string>): Promise<{ rows: InvoiceRow[]; next: string | null; first: boolean }> {
    const params: Record<string, string> = { customer, limit: String(INVOICES_PER_PAGE) };
    const cursor = !!after && INVOICE_CURSOR.test(after);
    if (cursor) params.starting_after = after!;
    let page: Record<string, unknown> | null;
    try {
        page = recordOrNull(await stripe('invoices', params, 'GET', DISPLAY_MS));
    } catch (err) {
        // only a refused cursor (400, 404): a rate limit or an outage is shown as one
        if (!cursor || !(err instanceof StripeError) || (err.status !== 400 && err.status !== 404)) throw err;
        return { ...(await listInvoices(customer, null)), first: true };
    }
    if (!Array.isArray(page?.data) || typeof page.has_more !== 'boolean') throw new Error('Incomplete invoice page');
    const data: unknown[] = page.data;
    if (data.length > INVOICES_PER_PAGE) throw new Error('Oversized invoice page');
    // Include hidden drafts in the export history: a repeated draft can also cycle the cursor.
    const seen = history ?? new Set<string>();
    for (const row of data) {
        if (!isRecord(row) || typeof row.id !== 'string' || !INVOICE_CURSOR.test(row.id)
            || row.id === after || seen.has(row.id)) throw new Error('Invalid invoice page');
        checkCustomer(row.customer, customer);
        seen.add(row.id);
    }
    if (page.has_more && !data.length) throw new Error('Missing invoice cursor');
    // the cursor is the last invoice Stripe returned, a hidden draft included, so no page is skipped
    const last = data.length ? String(recordOrNull(data[data.length - 1])?.id ?? '') : '';
    return { rows: data.map(invoiceRow).filter((r): r is InvoiceRow => r !== null), next: page.has_more ? last : null, first: !cursor };
}

/** The method Stripe charges, in Stripe's own order: a live subscription's default (where Checkout puts it), else
 * the customer's invoice default, else the newest card saved. The first default that exists wins, card or not. */
export async function defaultCard(customer: string): Promise<CardView | null> {
    // one DISPLAY_MS for all three reads, not each
    const until = Date.now() + DISPLAY_MS;
    const left = () => Math.max(1, until - Date.now());
    // Stripe's list leaves out canceled ones; a live one is preferred to an incomplete or paused one
    const subs = await stripe('subscriptions', { customer, limit: '10', 'expand[]': 'data.default_payment_method' }, 'GET', left());
    const data: unknown = recordOrNull(subs)?.data;
    if (!Array.isArray(data) || !data.every(isRecord)) throw new Error('Incomplete billing methods');
    const all = data;
    const method = (value: unknown) => {
        checkCustomer(recordOrNull(value)?.customer, customer);
        return cardView(value);
    };
    const LIVE = ['active', 'trialing', 'past_due'];
    // ponytail: one method shown; two live subscriptions on two cards show the newest subscription's
    for (const s of [...all.filter((s) => typeof s.status === 'string' && LIVE.includes(s.status)), ...all]) {
        checkCustomer(s.customer, customer);
        if (s.default_payment_method) return method(s.default_payment_method);
    }
    const c = await stripe(`customers/${encodeURIComponent(customer)}`, { 'expand[]': 'invoice_settings.default_payment_method' }, 'GET', left());
    if (!isRecord(c) || c.deleted) throw new Error('Billing customer unavailable');
    checkCustomer(c.id, customer);
    const invoiceMethod = recordOrNull(c.invoice_settings)?.default_payment_method;
    if (invoiceMethod) return method(invoiceMethod);
    const pms = await stripe(`customers/${encodeURIComponent(customer)}/payment_methods`, { type: 'card', limit: '1' }, 'GET', left());
    if (!Array.isArray(pms?.data) || pms.data.length > 1 || !pms.data.every(isRecord)) {
        throw new Error('Incomplete saved payment methods');
    }
    return method(pms.data[0]);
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
const CHANGE_SENDS_PER_DAY = 3;
/** How long a started change can be finished by its link (a failure part-way may need Stripe back). */
const STARTED_TTL_S = 7 * 86_400;

/** Count one change link for `email` today; false past the cap. Fails closed. R2's create-only put makes each of
 * the day's slots claimable once, wherever the requests run (under auth/, so the daily sweep removes them); KV (dev,
 * no bucket) can let a burst through. */
export async function claimChangeSend(email: string, now = new Date()): Promise<boolean> {
    const day = now.toISOString().slice(0, 10);
    try {
        const b = bucket();
        if (b) {
            const h = await sha256Hex(email);
            for (let i = 0; i < CHANGE_SENDS_PER_DAY; i++) if (await b.put(`auth/chgn/${h}/${day}/${i}.json`, '{}', { onlyIf: { etagDoesNotMatch: '*' } })) return true;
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
const ROWS = (e: string) => [`pro:cust:${e}`, `bill:subs:${e}`, `pro:acct:${e}`, `pro:board:${e}`, `pro:board-mbb:${e}`,
    `pro:filters:${e}`, `pro:noplan:${e}`, ...SAVED_TEAM_LEAGUES.map((lg) => `plus:teams:${e}:${lg}`),
    ...STAR_LEAGUES.map((lg) => `plus:players:${e}:${lg}`), alertsKey(e)];
/** The download and export counters (R2, keyed by a hash of the address): moved too, so a new address is no new quota. */
const QUOTAS = async (e: string) => { const h = await sha256Hex(e); return [`quota/dl/${h}.json`, `quota/plus/${h}.json`]; };
const ENDED = new Set(['canceled', 'incomplete_expired']);
// Paused and unpaid can end access but still need moving or canceling.
const SUBSCRIPTION_STATUSES = new Set([...ENDED, 'active', 'trialing', 'past_due', 'incomplete', 'unpaid', 'paused']);
const lockKey = async (from: string) => `chg/lock/${await sha256Hex(from)}.json`;

/**
 * One change at a time per address, old or new: an R2 create-only lock naming the change's token, taken on both
 * addresses when it starts and dropped when it finishes; a deletion takes it too. 'mine': this token holds it (a retry); 'new':
 * just taken; 'busy': another change or deletion holds it and its token is still live (its link finishes it). A lock whose
 * token is gone is taken over.
 * No bucket (dev): always 'new'.
 */
export async function lockChange(address: string, token: string): Promise<'mine' | 'new' | 'busy'> {
    const b = bucket();
    if (!b) return 'new';
    const k = await lockKey(address);
    for (let i = 0; i < 2; i++) {
        if (await b.put(k, token, { onlyIf: { etagDoesNotMatch: '*' } })) return 'new';
        const cur = await b.get(k);
        if (!cur) continue;
        const held = await cur.text();
        if (held === token) return 'mine';
        if ((await kv().get(`pro:chg:${held}`)) !== null || (await kv().get(`pro:del:${held}`)) !== null) return 'busy';
        if (await b.put(k, token, { onlyIf: { etagMatches: cur.etag } })) return 'new';
    }
    return 'busy';
}

interface AccountSubscription {
    id: string;
    customer?: unknown;
    metadata?: { gop_email?: unknown } | null;
}

const SUB_ID = /^sub_\w+$/;

/** The address's subscriptions not yet ended, read fresh: its plan row's own (Stripe's search lags up to a minute),
 * the search's (a second purchase, a part past its grace), and `cleared` (ids a deletion's first try recorded).
 * Left out: a stale row's ended subscription, one Stripe no longer has, and one naming another address by now (an
 * email change moved it, and search still lists it here) unless it names `alsoNaming`, or nothing and is `cleared`.
 * `anyOwner` leaves none of those last out: the clean-up keeps an account whose plan row's subscription still bills. */
export async function liveSubscriptions(email: string, ent: unknown, opts: { alsoNaming?: string; cleared?: string[]; anyOwner?: boolean } = {}): Promise<AccountSubscription[]> {
    const { alsoNaming, cleared = [], anyOwner = false } = opts;
    const parts = entitlementParts(ent);
    const ids = new Set([parts.pro?.sub, parts.plus?.sub, ...cleared].filter((s): s is string => !!s && SUB_ID.test(s)));
    for (const who of alsoNaming ? [email, alsoNaming] : [email]) {
        for (const s of await subscriptionsFor(who)) if (typeof s?.id === 'string' && !ENDED.has(s?.status)) ids.add(s.id);
    }
    const mine = (s: AccountSubscription) => {
        const e = subscriptionState(s).email ?? '';
        return anyOwner || e === email || (!!alsoNaming && e === alsoNaming) || (e === '' && cleared.includes(s.id));
    };
    // one id Stripe no longer knows (another mode's, a typo from /admin) is gone, not a reason to fail every retry
    const requested = [...ids];
    const got = await Promise.allSettled(requested.map(getSubscription));
    const subs = got.map((r, i) => {
        if (r.status === 'fulfilled') {
            // Never migrate or delete a subscription on an ambiguous lookup.
            const row = recordOrNull(r.value);
            if (!row || row.id !== requested[i] || !SUB_ID.test(requested[i])
                || typeof row.status !== 'string' || !SUBSCRIPTION_STATUSES.has(row.status)) throw new Error('Malformed subscription');
            // A prior deletion can legitimately have cleared the address. Never interpret
            // malformed ownership as a cleared key or as a subscription that moved elsewhere.
            const metadata = recordOrNull(row.metadata);
            const owner = metadata?.gop_email;
            if ((row.metadata != null && !metadata)
                || (owner !== undefined && (typeof owner !== 'string' || !isEmail(owner.trim())))) {
                throw new Error('Malformed subscription metadata');
            }
            return { ...row, id: requested[i], status: row.status, metadata };
        }
        if (r.reason instanceof StripeError && r.reason.status === 404) return null;
        throw r.reason;
    });
    return subs.filter(s => s !== null).filter(s => !ENDED.has(s.status) && mine(s));
}

export type EmailChange = { result: 'done'; to: string } | { result: 'expired' | 'elsewhere' | 'taken' | 'failed' | 'busy' | 'moved' };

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
 * Both addresses share the entitlement writer guard with admin and billing.
 */
export async function finishEmailChange(token: string, signedIn: string | null): Promise<EmailChange> {
    if (!/^[0-9a-f]{64}$/.test(token)) return { result: 'expired' };
    try {
        return await moveAccount(token, signedIn);
    } catch (err) {
        if (err instanceof EntitlementBusy) return { result: 'busy' };
        console.warn(`[account] email change: ${(err as Error)?.name ?? 'error'}`);
        return { result: 'failed' };
    }
}

// The receipt is only an acknowledgement. It contains neither address and never grants a session.
// R2 covers stale KV reads. KV outlives the daily sweep of auth/ and the started link.
export async function emailChangeCompleted(token: string): Promise<boolean> {
    if (!/^[0-9a-f]{64}$/.test(token)) return false;
    const hash = await sha256Hex(token);
    return !!(await bucket()?.get(`auth/chgdone/${hash}.json`)) || (await kv().get(`pro:chgdone:${hash}`)) === '1';
}

interface ChangeAttempt { recovering: boolean; cleanupFailed: boolean }

async function moveAccount(token: string, signedIn: string | null): Promise<EmailChange> {
    if (await emailChangeCompleted(token)) return { result: 'moved' };
    const key = `pro:chg:${token}`;
    const t = await kv().get(key, 'json') as { from?: unknown; to?: unknown; started?: unknown } | null;
    if (!t || typeof t.from !== 'string' || typeof t.to !== 'string') return { result: 'expired' };
    if (t.from !== signedIn) return { result: 'elsewhere' };
    const hash = await sha256Hex(token);
    const b = bucket();
    const attempt: ChangeAttempt = { recovering: false, cleanupFailed: false };
    if (!b) return moveLocked(token, hash, t.from, t.to, t.started === true, attempt);

    // Only a finished attempt can mark its own nonce for recovery. Replace that exact attempt
    // atomically so concurrent clicks cannot both inherit locks left by an R2 outage.
    const runKey = `auth/chgrun/${hash}.json`;
    const prior = await b.get(runKey);
    if (prior && !(await kv().get(`pro:chgfailed:${await prior.text()}`))) return { result: 'busy' };
    const id = crypto.randomUUID();
    const onlyIf = prior ? { etagMatches: prior.etag } : { etagDoesNotMatch: '*' };
    if (!await b.put(runKey, id, { onlyIf })) return { result: 'busy' };
    attempt.recovering = !!prior;
    try {
        if (await emailChangeCompleted(token)) return { result: 'moved' };
        return await moveLocked(token, hash, t.from, t.to, t.started === true, attempt);
    } finally {
        if (!attempt.cleanupFailed) {
            try { await b.delete(runKey); } catch { attempt.cleanupFailed = true; }
        }
        if (attempt.cleanupFailed) await kv().put(`pro:chgfailed:${id}`, '1', { expirationTtl: STARTED_TTL_S });
    }
}

async function moveLocked(token: string, hash: string, from: string, to: string, persisted: boolean, attempt: ChangeAttempt): Promise<EmailChange> {
    return withEntitlementWrites([from, to], writes => moveRows(token, hash, from, to, persisted, attempt, writes), { protectHolds: true });
}

async function moveRows(token: string, hash: string, from: string, to: string, persisted: boolean, attempt: ChangeAttempt, writes: EntitlementWrites): Promise<EmailChange> {
    const key = `pro:chg:${token}`;
    const b = bucket();
    // A duplicate click can see both locks before the destination has been checked. Mirror the
    // started bit during KV replication lag (auth/ is swept daily). Older changes still have KV.
    const startedKey = `auth/chg/${hash}.json`;
    const source = await lockChange(from, token);
    if (source === 'busy') return { result: 'busy' };
    const acquired = source === 'new' ? [from] : [];
    let oldEnt: unknown;
    let old: (string | null)[];
    let subs: AccountSubscription[];
    let states: Awaited<ReturnType<typeof withHolds>>;
    let started = false;
    try {
        const retry = persisted || (source === 'mine' && !!(await b?.get(startedKey)));
        // Only the failed preflight's successor can reclaim its locks. It must check
        // destination availability again. Started moves must still own both locks.
        const reclaim = !retry && attempt.recovering;
        const expected = retry && b ? 'mine' : 'new';
        if (source !== expected && !reclaim) return { result: 'busy' };
        if (source === 'mine' && reclaim) acquired.push(from);
        const destination = await lockChange(to, token);
        if (destination === 'busy') return { result: 'busy' };
        if (destination === 'new' || reclaim) acquired.push(to);
        if (destination !== expected && !reclaim) return { result: 'busy' };
        started = retry;
        oldEnt = writes.read(from);
        old = await Promise.all(ROWS(from).map((k) => kv().get(k)));
        subs = await liveSubscriptions(from, oldEnt, { alsoNaming: retry ? to : undefined });
        // Validate before marking the move started or making any Stripe changes.
        states = await withHolds(subs.map(subscriptionState), verifiedHold);
        if (!retry) {
            const toParts = entitlementParts(writes.read(to));
            const taken = toParts.pro || toParts.plus || (await kv().get(`pro:cust:${to}`)) !== null
                || (await subscriptionsFor(to)).some((s) => !ENDED.has(s?.status));
            if (taken) return { result: 'taken' };
            if (oldEnt === null && old.every((v) => v === null) && !subs.length) return { result: 'expired' };
            await writes.checkpoint();
            await kv().put(key, JSON.stringify({ from, to, started: true }), { expirationTtl: STARTED_TTL_S });
            started = true;
            await b?.put(startedKey, '1');
        }
    } finally {
        if (!started && acquired.length) {
            try { await b?.delete(await Promise.all(acquired.map(lockKey))); }
            catch { attempt.cleanupFailed = true; }
        }
    }
    // an open Checkout tab of the old address, paid after the move, would grant the old address: expired first; one
    // paid whose webhook hasn't landed yet (or Stripe unsure) waits, and the retry moves what it made
    await writes.checkpoint();
    if ((await expireOpenCheckouts(from)) !== 'clear') return { result: 'failed' };
    try {
        for (const s of subs) if (s?.metadata?.gop_email !== to) {
            await writes.checkpoint();
            await stripe(`subscriptions/${encodeURIComponent(s.id)}`, { 'metadata[gop_email]': to });
        }
        // every customer a moved subscription bills (a signed-out purchase made its own), and the stored one
        const customers = new Set([old[0], ...subs.map((s) => s?.customer)].filter((c): c is string => typeof c === 'string' && /^cus_\w+$/.test(c)));
        for (const c of customers) {
            await writes.checkpoint();
            await stripe(`customers/${encodeURIComponent(c)}`, { email: to });
        }
    } catch (err) {
        if (err instanceof EntitlementBusy) throw err;
        const status = err instanceof StripeError ? err.status : 'error';
        // 401/403: the restricted key lacks Subscriptions or Customers write, a setup gap a retry won't fix
        if (status === 401 || status === 403) console.error(`[account] email change: Stripe refused the key (${status})`);
        else console.warn(`[account] email change: Stripe not updated (${status})`);
        return { result: 'failed' };
    }
    try {
        await updateEntitlement(to, (cur) => {
            const merged = mergeEntitlementRows(cur, oldEnt);
            const r = applySubscriptions(merged, states);
            return r.changed ? r.row : merged;
        }, writes);
        // the views are written fresh below when anything moved: copying them too would put the key twice in a second
        const copy = (k: string) => !(subs.length && k.startsWith('bill:subs:'));
        const cur = await Promise.all(ROWS(to).map((k) => kv().get(k)));
        await writes.checkpoint();
        await Promise.all(ROWS(to).map((k, i) => (copy(k) && old[i] !== null && cur[i] === null ? kv().put(k, old[i]!) : null)));
        await writes.checkpoint();
        if (subs.length) await writeSubscriptionViews(to, subs);
        if (b) {
            const [src, dst] = [await QUOTAS(from), await QUOTAS(to)];
            // the old address's count wins: the new one can't have downloaded since (it has no cookie until this ends),
            // and a lapsed account's leftover counter is no allowance
            for (const [i, k] of src.entries()) {
                const o = await b.get(k);
                await writes.checkpoint();
                if (o) await b.put(dst[i], await o.text());
            }
            await writes.checkpoint();
            await b.delete(src);
        }
        // the old address's cookies, before its rows go: a refused write fails here with nothing at `from` removed yet,
        // and the same link retries it. A failure after it (a refused delete) refuses this browser's cookie too: the
        // retry needs a fresh sign-in as the old address first, which postdates the mark
        await writes.checkpoint();
        await signOutEverywhere(from);
        await writes.store(from, null);
        await writes.checkpoint();
        await Promise.all(ROWS(from).map((k) => kv().delete(k)));
        forgetPlusViewer(from);  // resources/pro.ts holds the entitlement read for 15 s; this isolate drops it now
        await forgetSignIns(from, to);  // the sign-in log's rows follow the account (never throws)
        await kv().put(`pro:chgdone:${hash}`, '1', { expirationTtl: STARTED_TTL_S });
        await b?.put(`auth/chgdone/${hash}.json`, '1');
    } catch (err) {
        if (err instanceof EntitlementBusy) throw err;
        console.warn(`[account] email change: rows not moved (${(err as Error)?.name ?? 'error'})`);
        return { result: 'failed' };
    }
    // The move is committed. If R2 cleanup fails, still retire the token so its locks can be reclaimed.
    await b?.delete([await lockKey(from), await lockKey(to), startedKey]).catch(() => {});
    // the token's TTL clears it if this delete is refused (one write per key per second)
    await kv().delete(key).catch(() => {});
    await sendEmail({
        to: from,
        subject: 'Your Game on Paper account moved',
        text: `Your Game on Paper account now uses ${to}. Sign in with that address from now on; your plan and receipts moved with it.\n\nIf you didn't make this change, reply to this email.`,
    }).catch(() => false);
    return { result: 'done', to };
}

/** The most invoices an export lists, newest first. */
const EXPORT_INVOICES = 100;

/** Everything kept under the signed-in address, for its owner (/account/export): profile, plan, subscriptions, usage,
 * saved lists and invoices. Read only from the address's own keys and the customer stored for it. */
export async function exportAccount(email: string, now = new Date()): Promise<Record<string, unknown>> {
    let complete = true;   // every section read; invoices_complete: the invoice list alone
    const miss = () => { complete = false; return null; };
    const json = (k: string) => kv().get(k, 'json').catch(miss);
    const invoices: InvoiceRow[] = [];
    let invoicesComplete = true;
    // an unreadable customer row is an incomplete list, not an empty one
    const customer = await kv().get(`pro:cust:${email}`).catch(() => { invoicesComplete = false; return null; });
    if (customer !== null) {
        try {
            if (!customer.trim()) throw new Error('Missing billing customer');
            const history = new Set<string>();
            let after: string | null = null;
            let pages = 0;   // drafts are read but not listed: the bound counts pages
            do {
                const page = await listInvoices(customer, after, history);
                // a refused cursor answers page one again: stop rather than list it twice
                if (after && page.first) { after = 'refused'; break; }
                invoices.push(...page.rows);
                after = page.next;
            } while (after && invoices.length < EXPORT_INVOICES && ++pages < Math.ceil(EXPORT_INVOICES / INVOICES_PER_PAGE));
            invoicesComplete = !after;
        } catch { invoicesComplete = false; }
    }
    return {
        exported_at: now.toISOString(),
        email,
        profile: parseAccount(await json(`pro:acct:${email}`)),
        plan: await json(`pro:ent:${email}`),
        subscriptions: await readSubscriptionViews(email).catch(miss),
        usage: { downloads: await readDownloadUsage(email, now).catch(miss), csv_exports_today: await readExportUsage(email, now).catch(miss) },
        saved: {
            board: await json(`pro:board:${email}`),
            board_mbb: await json(`pro:board-mbb:${email}`),
            filters: await json(`pro:filters:${email}`),
            teams: Object.fromEntries(await Promise.all(SAVED_TEAM_LEAGUES.map(async (lg) => [lg, await json(`plus:teams:${email}:${lg}`)]))),
            players: Object.fromEntries(await Promise.all(STAR_LEAGUES.map(async (lg) => [lg, await json(`plus:players:${email}:${lg}`)]))),
            // the followed teams and players; the browsers their alerts go to as a count, each address being that browser's secret
            alerts: await readAlerts(email).then((d) => ({ follows: d.follows, browsers: d.devices.length })).catch(miss),
        },
        invoices: invoices.slice(0, EXPORT_INVOICES),
        invoices_complete: invoicesComplete,
        complete: complete && invoicesComplete,
    };
}

/** A deletion waiting on the link mailed to the address. */
export async function startDeletion(email: string): Promise<string> {
    const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await kv().put(`pro:del:${token}`, JSON.stringify({ email, at: Date.now() }), { expirationTtl: PRO_TOKEN_TTL_S });
    return token;
}

export type Deletion = 'done' | 'expired' | 'elsewhere' | 'failed' | 'busy';

/** The address a deletion link was mailed for, or null (expired, forged): the GET page says so before the button. */
export async function deletionEmail(token: string): Promise<string | null> {
    if (!/^[0-9a-f]{64}$/.test(token)) return null;
    const t = await kv().get(`pro:del:${token}`, 'json').catch(() => null) as { email?: unknown } | null;
    return typeof t?.email === 'string' ? t.email : null;
}

/** When an address (its hash) was last deleted; under auth/, so the daily sweep removes it. */
const deletedKey = (hash: string) => `auth/deldone/${hash}.json`;

/** Drop `token`'s lock on the address, if it holds it. */
export async function unlockChange(address: string, token: string): Promise<void> {
    const b = bucket();
    const k = await lockKey(address);
    if (b && (await (await b.get(k))?.text()) === token) await b.delete(k);
}

/** Everything kept under an address, removed (step 2 of finishDeletion, and the clean-up). The caller holds the
 * address's lock as `token` and has checked its subscriptions. Throws part-way; safe to repeat. `except`: a row the
 * caller removes itself. */
export async function removeAddress(email: string, token: string, writes: EntitlementWrites, except?: string): Promise<void> {
    const b = bucket();
    const h = await sha256Hex(email);
    await writes.store(email, null);
    await writes.checkpoint();
    await Promise.all(ROWS(email).filter((k) => k !== except).map((k) => kv().delete(k)));
    // the counters (after the plan row: a failure above must not leave a plan with fresh ones) and today's change-link
    // marks (older ones the daily sweep took)
    if (b) {
        const day = new Date().toISOString().slice(0, 10);
        await b.delete([...(await QUOTAS(email)), ...Array.from({ length: CHANGE_SENDS_PER_DAY }, (_, i) => `auth/chgn/${h}/${day}/${i}.json`)]);
    }
    forgetPlusViewer(email);
    await forgetSignIns(email);  // the address's sign-in log rows (never throws)
    // a second past now: a cookie minted earlier in this same second is refused too
    await signOutEverywhere(email, Math.floor(Date.now() / 1000) + 1);
    await unlockChange(email, token);
    // last: a retry after a failure above must not find its own link spent
    if (b) await b.put(deletedKey(h), String(Date.now()));
    else await kv().put(`pro:deldone:${email}`, String(Date.now()), { expirationTtl: 86_400 });
}

/**
 * Delete the account the link was mailed for, from the browser signed in as it.
 * 0. The address's change lock is taken (lockChange): an email change part-way through answers 'busy' (its link
 *    finishes it first), and none can start until this one is done.
 * 1. The live subscriptions' ids are recorded before any write, on the token and in R2 (one whose address a first try
 *    cleared is found by neither the row nor search again, and R2 answers a retry in any colo), the address's open
 *    Checkout tabs are expired (one paid but not
 *    landed waits), then each subscription loses metadata.gop_email (so its cancel webhook writes nothing back under
 *    the address) and is canceled at once, without a refund. The customer and its invoices stay: the business's
 *    records.
 * 2. KV and R2: the plan row, ROWS, the usage counters, the lock and today's link marks go, and every cookie for the
 *    address is refused (pro:since, the cookie's lifetime). Left to expire on their own: pro:since, the sign-in
 *    cooldowns and the KV fallback's link counts (each with a TTL), and bill:open (emptied by step 1).
 * Safe to repeat: a failure part-way answers 'failed' and the same link finishes it (for 7 days once started); until
 * then the lock stays held, so no email change can start. Done, it marks the address deleted for a day: every link
 * mailed before then is spent, so neither this one (if its delete is refused) nor another the address asked for can
 * delete an account made after.
 * Cancellation and row removal hold the same write guard as subscription sync.
 */
export async function finishDeletion(token: string, signedIn: string | null): Promise<Deletion> {
    if (!/^[0-9a-f]{64}$/.test(token)) return 'expired';
    const key = `pro:del:${token}`;
    const t = await kv().get(key, 'json') as { email?: unknown; subs?: unknown; at?: unknown; started?: unknown } | null;
    if (!t || typeof t.email !== 'string') return 'expired';
    if (t.email !== signedIn) return 'elsewhere';
    const email = t.email;
    try {
        return await withEntitlementWrites([email], writes => deleteRows(token, key, email, t, writes));
    } catch (err) {
        return err instanceof EntitlementBusy ? 'busy' : 'failed';
    }
}

async function deleteRows(token: string, key: string, email: string, t: { subs?: unknown; at?: unknown; started?: unknown }, writes: EntitlementWrites): Promise<Deletion> {
    const b = bucket();
    const at = typeof t.at === 'number' ? t.at : 0;
    const doneKey = deletedKey(await sha256Hex(email));
    const started = `del/${await sha256Hex(token)}.json`;
    let doneAt = 0;
    let recorded: unknown = null;
    try {
        doneAt = Number(b ? await (await b.get(doneKey))?.text() : await kv().get(`pro:deldone:${email}`)) || 0;
        const raw = b ? await (await b.get(started))?.text() : null;
        try { recorded = JSON.parse(raw ?? 'null'); } catch { /* unreadable: the token's list */ }
    } catch { return 'failed'; }
    // spent: a deletion finished after this link was mailed, or this link's own finished with its KV delete refused
    if (at < doneAt || recorded === 'done') return 'expired';
    try {
        if ((await lockChange(email, token)) === 'busy') return 'busy';
        const cleared = [...new Set([t.subs, recorded].flatMap((l) => (Array.isArray(l) ? l : [])))]
            .filter((s): s is string => typeof s === 'string' && SUB_ID.test(s));
        const subs = await liveSubscriptions(email, writes.read(email), { cleared });
        const ids = [...new Set([...cleared, ...subs.map((s) => s.id)])];
        // started: the link lives 7 days, so a later failure can still be retried
        await writes.checkpoint();
        if (t.started !== true || ids.length > cleared.length) {
            await kv().put(key, JSON.stringify({ email, at, subs: ids, started: true }), { expirationTtl: STARTED_TTL_S });
            if (b) await b.put(started, JSON.stringify(ids));
        }
        // an open tab of this address, paid after the deletion, would bring the plan back
        await writes.checkpoint();
        if ((await expireOpenCheckouts(email)) !== 'clear') return 'failed';
        for (const s of subs) {
            const id = encodeURIComponent(s.id);
            await writes.checkpoint();
            if (s?.metadata?.gop_email) await stripe(`subscriptions/${id}`, { 'metadata[gop_email]': '' });
            await writes.checkpoint();
            await stripe(`subscriptions/${id}`, {}, 'DELETE');
        }
    } catch (err) {
        if (err instanceof EntitlementBusy) throw err;
        const status = err instanceof StripeError ? err.status : 'error';
        if (status === 401 || status === 403) console.error(`[account] delete: Stripe refused the key (${status})`);
        else console.warn(`[account] delete: subscriptions not canceled (${status})`);
        return 'failed';
    }
    try {
        await removeAddress(email, token, writes);
    } catch (err) {
        if (err instanceof EntitlementBusy) throw err;
        console.warn(`[account] delete: rows not removed (${(err as Error)?.name ?? 'error'})`);
        return 'failed';
    }
    // a spent link left live could delete the address's next account: one more try past KV's one-write-a-second limit
    const drop = () => kv().delete(key).then(() => true, () => false);
    const gone = (await drop()) || (await new Promise((r) => setTimeout(r, 1_100)), await drop());
    // its R2 record goes with it; a link still in KV keeps it, marked spent for the link's 7 days (no address in it)
    if (b) await (gone ? b.delete(started) : b.put(started, '"done"')).catch(() => {});
    await sendEmail({
        to: email,
        subject: 'Your Game on Paper account is deleted',
        text: `Your Game on Paper account for ${email} is deleted, and any subscription is canceled. Stripe keeps your receipts and invoices; reply to this email if you need a copy.`,
    }).catch(() => false);
    return 'done';
}
