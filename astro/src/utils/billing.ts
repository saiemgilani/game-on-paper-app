import { recordOrNull } from './record';
// Stripe billing for Plus and Pro (lanes G5/G7): the pure half. Storage and the Stripe API are
// resources/billing.ts; the routes are pages/billing/*.ts.
//
// Plans are Stripe prices found by lookup key (created once per mode, test and live, with the same
// keys), so no price id lives in env. Every webhook event about a subscription re-reads every
// subscription of that address from Stripe and applies their current states through
// utils/entitlements.ts: Stripe does not order deliveries, and the current state is always right
// however late an event arrives. A Portal switch to a price without one of these keys leaves the row
// as it was, so the Portal must offer only these prices. A price whose key moved away (a price change)
// keeps the plan Checkout recorded, but only while the subscription is still on that same price (planOf).
//
// The entitlement row's email comes from the subscription's `metadata.gop_email`, which only this
// Worker sets (the Checkout route, with the secret key). A subscription without it (a Payment Link,
// one made in the dashboard) is left to /admin, as every sale was before this.

import { entitlementParts, entitlementRow, grantEntitlement, revokeEntitlement, type EntitlementRow, type EntitlementTier } from './entitlements';
import { normalizeEmail } from './pro';

type Interval = 'monthly' | 'annual';
/** `cents`: what one period costs in US dollars. /pricing prints it, and Checkout sells only a Stripe price that matches it (sameTerms). */
export interface Plan { key: string; product: 'plus' | 'pro'; tier: EntitlementTier; interval: Interval; cents: number; label: string; flag: 'gop-plus' | 'pro' }

/** Self-serve card plans; their Stripe prices carry these lookup keys. Program, Agency and the add-ons are invoiced (/admin). */
const PLANS: readonly Plan[] = [
    { key: 'gop_plus_annual', product: 'plus', tier: 'plus', interval: 'annual', cents: 5500, label: 'Plus, annual', flag: 'gop-plus' },
    { key: 'gop_plus_monthly', product: 'plus', tier: 'plus', interval: 'monthly', cents: 600, label: 'Plus, monthly', flag: 'gop-plus' },
    { key: 'gop_analyst_annual', product: 'pro', tier: 'analyst', interval: 'annual', cents: 24900, label: 'Analyst, annual', flag: 'pro' },
    { key: 'gop_analyst_monthly', product: 'pro', tier: 'analyst', interval: 'monthly', cents: 2900, label: 'Analyst, monthly', flag: 'pro' },
    { key: 'gop_pro_annual', product: 'pro', tier: 'pro', interval: 'annual', cents: 149900, label: 'Pro, annual', flag: 'pro' },
    { key: 'gop_pro_monthly', product: 'pro', tier: 'pro', interval: 'monthly', cents: 17900, label: 'Pro, monthly', flag: 'pro' },
];

export function planByKey(key: unknown): Plan | null {
    return PLANS.find((p) => p.key === key) ?? null;
}

/** "$55", "$1,499": a plan's price as /pricing prints it. Whole dollars only. */
export function planPrice(key: string): string {
    const plan = planByKey(key);
    if (!plan) throw new Error(`no such plan: ${key}`);
    return `$${(plan.cents / 100).toLocaleString('en-US')}`;
}

/** Whether a Stripe price charges what /pricing says for `plan`: the amount, in US dollars, every month or every year. */
export function sameTerms(plan: Plan, price: any): boolean {
    return price?.unit_amount === plan.cents && price?.currency === 'usd' && price?.recurring?.interval_count === 1
        && price?.recurring?.interval === (plan.interval === 'annual' ? 'year' : 'month');
}

/**
 * The plan of a subscription `item`: its price's lookup key, else (that key moved to a new price, so running
 * subscriptions sit on the old, keyless one) the plan Checkout recorded in the metadata, but only while the item is
 * still on the price Checkout sold (`gop_price`). A Portal switch keeps the old metadata, so without that match a
 * Pro subscriber moved onto an old keyless Plus price would keep reading as Pro; subscriptions from before
 * `gop_price` get no fallback at all.
 */
export function planOf(sub: any, item: any): Plan | null {
    const keyed = planByKey(item?.price?.lookup_key);
    if (keyed) return keyed;
    const sold = sub?.metadata?.gop_price;
    return typeof sold === 'string' && sold !== '' && item?.price?.id === sold ? planByKey(sub?.metadata?.gop_plan) : null;
}

/** Access runs this long past the paid period's end, so a renewal charged a few hours late never locks anyone out. */
export const GRACE_MS = 3 * 86_400_000;
/** Stripe's default tolerance for a signed timestamp. */
const SIGNATURE_TOLERANCE_S = 300;
/** Stripe events are a few KB; anything this big is not one. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function sameHex(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

/**
 * Whether `header` (Stripe-Signature: `t=<unix>,v1=<hex>[,v1=...]`) signs the raw `payload` bytes with
 * `secret`: HMAC-SHA256 over `<t>.<payload>`, `t` within the tolerance. Any one v1 may match (a secret
 * being rolled sends two). Over the bytes, never a decoded string, so nothing is re-encoded first.
 */
export async function verifyStripeSignature(payload: Uint8Array, header: string | null, secret: string,
                                            nowS = Math.floor(Date.now() / 1000)): Promise<boolean> {
    if (!header || !secret) return false;
    let ts: number | null = null;
    const sigs: string[] = [];
    for (const part of header.split(',')) {
        const [k, v = ''] = part.trim().split('=', 2);
        if (k === 't' && /^\d{1,12}$/.test(v)) ts = Number(v);
        else if (k === 'v1' && /^[0-9a-f]{64}$/.test(v)) sigs.push(v);
    }
    if (ts === null || !sigs.length || Math.abs(nowS - ts) > SIGNATURE_TOLERANCE_S) return false;
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prefix = new TextEncoder().encode(`${ts}.`);
    const signed = new Uint8Array(prefix.length + payload.length);
    signed.set(prefix);
    signed.set(payload, prefix.length);
    const want = hex(await crypto.subtle.sign('HMAC', key, signed));
    let ok = false;
    for (const s of sigs) ok = sameHex(want, s) || ok;  // every candidate checked: no early exit
    return ok;
}

/** What the entitlement needs from a Stripe subscription (API version pinned in resources/billing.ts). `hold`:
 * why its paid access was ended before its period (holdReason), set from bill:hold:<id> by resources/billing.ts withHolds. */
export interface SubscriptionState { id: string; status: string; email: string | null; plan: Plan | null; periodEnd: number | null; customer: string | null; hold?: string | null }

export function subscriptionState(sub: any): SubscriptionState {
    const items: any[] = Array.isArray(sub?.items?.data) ? sub.items.data : [];
    const item = items.find((i) => planByKey(i?.price?.lookup_key)) ?? items[0];
    // since 2025-03-31 the period lives on the item; older versions kept it on the subscription
    // While its latest invoice is unpaid the subscription grants nothing (periodEnd null: the row stays as it is).
    // A renewal moves the period forward while the subscription still reads `active`, before the invoice is
    // charged (an hour later, or days for a bank debit); an unpaid plan-switch invoice is the same. `invoice.paid`
    // grants once it's paid. A voided renewal never does: the owner grants that by hand (/admin).
    // shortcut: an unexpanded latest_invoice (a string) counts as paid; getSubscription always expands it
    const inv = sub?.latest_invoice;
    const unpaid = inv && typeof inv === 'object' && inv.status !== 'paid';
    const end = unpaid ? null : (item?.current_period_end ?? sub?.current_period_end);
    const email = typeof sub?.metadata?.gop_email === 'string' ? normalizeEmail(sub.metadata.gop_email) : '';
    return {
        id: String(sub?.id ?? ''),
        status: String(sub?.status ?? ''),
        email: email || null,
        plan: planOf(sub, item),
        periodEnd: typeof end === 'number' && Number.isFinite(end) ? end : null,
        customer: typeof sub?.customer === 'string' ? sub.customer : (sub?.customer?.id ?? null),
    };
}

/** Statuses that end access; `past_due`, `incomplete` and the rest leave the row as it is. */
const OVER = new Set(['canceled', 'unpaid', 'incomplete_expired', 'paused']);
export const PAID = new Set(['active', 'trialing']);
const RANK: Record<string, number> = { plus: 0, analyst: 1, pro: 2 };

/**
 * The row after every subscription of one address, in their current states, in one merge. Over (canceled,
 * unpaid, ...): end the part that subscription paid for. Paid (active, trialing): grant its tier to the period
 * end plus grace, forward only, lowest tier first so the highest is applied last. Anything else (past_due while
 * Stripe retries, incomplete): nothing, so past_due never raises or extends a tier; an unpaid renewal lapses at
 * the old period end plus grace. Ending one subscription while another is live re-grants the live one here.
 * `{changed: false}` = the stored row already says this: leave it alone (no write).
 */
export function applySubscriptions(current: unknown, subs: SubscriptionState[], now = Date.now()):
    { changed: true; row: EntitlementRow | null; detail: string } | { changed: false; detail: string } {
    let row: unknown = current;
    const notes: string[] = [];
    // a held subscription (refunded, disputed) ends its part whatever Stripe says it is: it still bills until canceled
    const over = (x: SubscriptionState) => OVER.has(x.status) || !!x.hold;
    for (const s of subs.filter(over)) {
        row = revokeEntitlement(revokeEntitlement(row, 'pro', { now, sub: s.id }), 'plus', { now, sub: s.id });
        notes.push(`${s.id} ${s.status}${s.hold ? ` held (${s.hold})` : ''}: its part ended`);
    }
    const paid = subs.filter((x) => !over(x) && PAID.has(x.status) && x.plan && x.periodEnd !== null)
        .sort((x, y) => RANK[x.plan!.tier] - RANK[y.plan!.tier]);
    for (const s of paid) {
        const expires = new Date(s.periodEnd! * 1000 + GRACE_MS).toISOString();
        row = grantEntitlement(row, { tier: s.plan!.tier, expires, sub: s.id }, { now, extend: true });
        notes.push(`${s.id} ${s.status}: ${s.plan!.tier} to ${expires.slice(0, 10)}`);
    }
    for (const s of subs.filter((x) => !over(x) && !paid.includes(x))) {
        notes.push(`${s.id} ${s.status}${PAID.has(s.status) ? ': no known price or period' : ''}: unchanged`);
    }
    const detail = notes.join('; ');
    const next = entitlementRow(entitlementParts(row, now));
    const same = JSON.stringify(next) === JSON.stringify(entitlementRow(entitlementParts(current, now)));
    return same ? { changed: false, detail } : { changed: true, row: next, detail };
}

/** One subscription's state applied alone (see applySubscriptions). */
export function applySubscription(current: unknown, s: SubscriptionState, now = Date.now()) {
    return applySubscriptions(current, [s], now);
}

// Refunds and disputes (owner decision 3, 2026-12-07, as sdv-db #368 does for the Data API): a cancel keeps access
// to the period end (the subscription stays `active` until then); a full refund of the current period's payment, or
// any dispute (an inquiry too) on one of the subscription's payments, ends the part it paid for at once. The
// subscription is **held** (bill:hold:<sub id>), so its later events (a plan switch, a Portal resume) can't give it
// back: Stripe keeps billing it until someone cancels it. A refund hold lifts once a renewal (a new period) is paid
// after it; a dispute hold when every open dispute closes won (or an inquiry closes); a lost dispute holds until an
// appeal is won. A dispute on an older period's payment holds too (a chargeback says the card wasn't theirs), as on
// SDV. A new subscription is new money and is never held. An admin grant (no subscription) is never touched by a hold.

/** Why a subscription's access ended early: the refunded charge ids, open and lost dispute ids, disputes already
 * closed in the merchant's favor (so a `created` delivered after its `closed` can't reopen one), and when the latest
 * refund was made (Unix s), so only a renewal made after it lifts the refund hold. */
export interface Hold { refunds: string[]; disputes: string[]; lost: string[]; closed: string[]; refundedAt: number }

/** Dispute outcomes that give access back (an inquiry closed without a chargeback, too). Any other keeps the hold. */
export const DISPUTE_RESTORES = new Set(['won', 'warning_closed']);
/** The most closed dispute ids a hold remembers. */
const CLOSED_KEPT = 20;

const EMPTY: Hold = { refunds: [], disputes: [], lost: [], closed: [], refundedAt: 0 };
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Whether `h` records anything worth storing (a hold, or a closed dispute to remember). */
export function holdKept(h: Hold | null): h is Hold {
    return !!h && [h.refunds, h.disputes, h.lost, h.closed].some((a) => a.length > 0);
}

/** A stored hold, or null for nothing (or nothing readable). */
export function parseHold(raw: unknown): Hold | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const h = { refunds: ids(r.refunds), disputes: ids(r.disputes), lost: ids(r.lost), closed: ids(r.closed),
        refundedAt: typeof r.refundedAt === 'number' ? r.refundedAt : 0 };
    return holdKept(h) ? h : null;
}

/** What still holds the subscription (the strongest), or null when nothing does. */
export function holdReason(h: Hold | null): string | null {
    if (!h) return null;
    if (h.lost.length) return `dispute lost ${h.lost.join(' ')}`;
    if (h.disputes.length) return `dispute ${h.disputes.join(' ')}`;
    return h.refunds.length ? `refund ${h.refunds.join(' ')}` : null;
}

/** `h` with a refund (a charge id) or a newly opened dispute (a dispute id) added at `at` (Unix s); idempotent. A
 * dispute already closed or lost isn't reopened by a late `created`. */
export function addHold(h: Hold | null, kind: 'refund' | 'dispute', ref: string, at: number): Hold {
    const cur = h ?? EMPTY;
    if (kind === 'refund') {
        return { ...cur, refunds: cur.refunds.includes(ref) ? cur.refunds : [...cur.refunds, ref], refundedAt: Math.max(cur.refundedAt, at) };
    }
    return [cur.disputes, cur.lost, cur.closed].some((a) => a.includes(ref)) ? cur : { ...cur, disputes: [...cur.disputes, ref] };
}

/** `h` once dispute `ref` closed with `outcome`: a restoring outcome drops it (from lost too: an appeal won) and
 * remembers it; `lost` holds until an appeal is won; anything else holds it as open, for a human (even a close
 * delivered before its `created`). One already closed in our favor stays so: its funds came back, so a `lost`
 * delivered late changes nothing. A refund made beside it still holds. */
export function closeDispute(h: Hold | null, ref: string, outcome: string): Hold {
    const cur = h ?? EMPTY;
    if (cur.closed.includes(ref)) return cur;
    const disputes = cur.disputes.filter((d) => d !== ref);
    if (DISPUTE_RESTORES.has(outcome)) {
        return { ...cur, disputes, lost: cur.lost.filter((d) => d !== ref),
            closed: cur.closed.includes(ref) ? cur.closed : [...cur.closed, ref].slice(-CLOSED_KEPT) };
    }
    if (outcome === 'lost') return { ...cur, disputes, lost: cur.lost.includes(ref) ? cur.lost : [...cur.lost, ref] };
    return cur.disputes.includes(ref) || cur.lost.includes(ref) ? cur : { ...cur, disputes: [...cur.disputes, ref] };
}

/** `h` once invoice `inv` of its subscription is seen: a renewal (a new period) paid after the latest refund lifts
 * the refund hold. Paid, not made: a renewal drafted before the refund and charged after it counts. A plan switch's
 * proration invoice doesn't (it would buy back a refunded period for a few dollars), nor does the refunded invoice
 * itself (paid before its refund); a dispute hold stays until it closes. */
export function liftRefunds(h: Hold, inv: any): Hold {
    const paidAt = inv?.status_transitions?.paid_at ?? inv?.created;  // `created` only if Stripe sent no paid_at
    const renewed = inv?.billing_reason === 'subscription_cycle' && inv?.status === 'paid' && typeof inv?.amount_paid === 'number'
        && inv.amount_paid > 0 && typeof paidAt === 'number' && paidAt > h.refundedAt;
    return renewed && h.refunds.length ? { ...h, refunds: [] } : h;
}

/**
 * Whether invoice `inv` paid for a period that was already over at `at` (Unix s): every line's service period ended
 * by then. A full refund of such a payment leaves the current period, paid by a later invoice, alone. An invoice
 * whose lines carry no period counts as current (a full refund then ends access).
 * Lines past the first page (Stripe includes up to 10; `has_more`) are unseen, so such an invoice counts as current.
 */
export function periodOver(inv: unknown, at: number): boolean {
    const lines = recordOrNull(recordOrNull(inv)?.lines);
    if (lines?.has_more || !Array.isArray(lines?.data)) return false;
    const ends = lines.data.map(line => recordOrNull(recordOrNull(line)?.period)?.end)
        .filter((end): end is number => typeof end === 'number');
    return ends.length > 0 && ends.every(end => end <= at);
}

/** The invoice's subscription id (`parent.subscription_details` since 2025-03-31, `subscription` before). */
export function invoiceSubscription(inv: Record<string, unknown>): string | null {
    const parent = recordOrNull(inv.parent);
    const id = recordOrNull(parent?.subscription_details)?.subscription ?? inv.subscription;
    const ref = typeof id === 'string' ? id : recordOrNull(id)?.id;
    return typeof ref === 'string' ? ref : null;
}

export function money(amount: unknown, currency: unknown): string {
    const cur = typeof currency === 'string' ? currency.toUpperCase() : 'USD';
    // Stripe amounts are in the currency's minor unit: cents, but whole yen, and thousandths of a dinar
    let digits = 2;
    try { digits = new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits ?? 2; } catch { /* unknown code: cents */ }
    const n = typeof amount === 'number' ? amount / 10 ** digits : NaN;
    return Number.isFinite(n) ? `${n.toFixed(digits)} ${cur}` : '?';
}

/** The failed-payment email: what happened, where to pay, and that access stays only until the paid date. */
export function paymentFailedEmail(o: { plan: string; through: string | null; payUrl: string | null; site: string; attempt: number | null }): { subject: string; text: string } {
    return {
        subject: 'Your Game on Paper payment failed',
        text: [
            `We could not take the payment for your Game on Paper ${o.plan} subscription${o.attempt ? ` (attempt ${o.attempt})` : ''}.`,
            '',
            o.payUrl ? `Pay the invoice or update your card here: ${o.payUrl}` : `Update your card here: ${o.site}/account`,
            `Manage your plan: ${o.site}/account`,
            '',
            `Stripe tries the card again over the next few days. ${o.through ? `Your access runs through ${o.through}; ` : ''}if the payment is not collected, the plan ends and access stops.`,
        ].join('\n'),
    };
}
