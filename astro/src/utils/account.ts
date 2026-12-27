// The self-serve account (lane G7): the pure half. Storage is resources/account.ts; the page is pages/account.astro.

import { planByKey, planOf } from './billing';
import { entitlementParts, entitlementRow, RANK, seatKey, SEAT_TIERS, type EntitlementRow } from './entitlements';

/** What /account shows of one Stripe subscription, stored by the webhook (bill:subs:<email>). */
export interface SubscriptionView {
    status: string
    plan: string | null           // lookup key
    periodEnd: number | null      // unix s: the current period's end as Stripe has it, paid or not
    cancelAtPeriodEnd: boolean
    cancelAt: number | null       // unix s: a scheduled end (the Portal's cancel sets it, as may the dashboard)
    customer?: string             // the Stripe customer it bills
    pending?: boolean             // the latest invoice is open or a draft: the new period isn't paid yet
    at: number                    // ms: when the sync that read this began (a later read wins)
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function subscriptionView(sub: any, now = Date.now()): SubscriptionView {
    const items: any[] = Array.isArray(sub?.items?.data) ? sub.items.data : [];
    const item = items.find((i) => planByKey(i?.price?.lookup_key)) ?? items[0];
    // getSubscription expands latest_invoice (resources/billing.ts): unpaid = the renewal or switch isn't paid yet
    const inv = sub?.latest_invoice;
    const pending = !!inv && typeof inv === 'object' && (inv.status === 'open' || inv.status === 'draft');
    return {
        status: String(sub?.status ?? ''),
        plan: planOf(sub, item)?.key ?? null,
        periodEnd: num(item?.current_period_end ?? sub?.current_period_end),
        cancelAtPeriodEnd: sub?.cancel_at_period_end === true,
        cancelAt: num(sub?.cancel_at),
        ...(typeof sub?.customer === 'string' ? { customer: sub.customer } : typeof sub?.customer?.id === 'string' ? { customer: sub.customer.id } : {}),
        ...(pending ? { pending } : {}),
        at: now,
    };
}

/** Most kept per address: the newest by `at`. */
export const MAX_VIEWS = 20;

/** `stored` with `fresh` laid over it (a subscription the search index hasn't caught up with stays), newest MAX_VIEWS kept.
 * A fresh view never replaces one stored from a later read (two syncs finishing out of order). */
export function mergeViews(stored: unknown, fresh: Record<string, SubscriptionView>): Record<string, SubscriptionView> {
    const old = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, SubscriptionView> : {};
    const ok = ([id, v]: [string, unknown]) => /^sub_\w+$/.test(id) && !!v && typeof v === 'object';
    const merged: Record<string, SubscriptionView> = Object.fromEntries(Object.entries(old).filter(ok));
    for (const [id, v] of Object.entries(fresh).filter(ok)) {
        if (!merged[id] || !((merged[id].at ?? 0) > (v.at ?? 0))) merged[id] = v;
    }
    const all = Object.entries(merged);
    return Object.fromEntries(all.sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MAX_VIEWS));
}

const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

/** The date a canceled subscription stops, or null while it renews. */
function endsOn(v: SubscriptionView): number | null {
    return v.cancelAt ?? (v.cancelAtPeriodEnd ? v.periodEnd : null);
}

/** One line for the account page: the subscription's state and its next date. */
export function subscriptionLine(v: SubscriptionView, now = Date.now()): string {
    const end = endsOn(v);
    switch (v.status) {
        case 'past_due': return 'Payment failed. Stripe is trying the card again; update it under Manage billing.';
        case 'incomplete': return 'Waiting for the first payment.';
        case 'paused': return 'Paused.';
        case 'canceled': case 'unpaid': case 'incomplete_expired': return 'Ended.';
        case 'active': case 'trialing': {
            const what = v.status === 'trialing' ? 'Trial' : 'Active';
            if (end !== null) return `${what}, canceled: ends on ${day(end)}. Resume it under Manage billing to keep it.`;
            if (v.pending) return `${what}: the latest payment is still being collected.`;
            // a period end already past: the renewal hasn't reached us yet, so no date that reads wrong
            return v.periodEnd !== null && v.periodEnd * 1000 > now ? `${what}: renews on ${day(v.periodEnd)}.` : `${what}: renewal in progress.`;
        }
        default: return v.status ? `${v.status}.` : 'Unknown.';
    }
}

/** Every tier's name, for the account and billing-success pages. */
export const TIER_LABEL: Record<string, string> = { plus: 'Plus', analyst: 'Analyst', pro: 'Pro', program: 'Program', agency: 'Agency' };

/** One invoice as /account shows it. */
export interface InvoiceRow {
    id: string; number: string | null; created: number; total: number; currency: string; status: string
    hostedUrl: string | null; pdfUrl: string | null
}

const https = (v: unknown) => (typeof v === 'string' && v.startsWith('https://') ? v : null);

/** A Stripe invoice reduced to what the customer sees; null for a draft (not sent, may still change). */
export function invoiceRow(inv: any): InvoiceRow | null {
    if (typeof inv?.id !== 'string' || inv.status === 'draft') return null;
    return {
        id: inv.id,
        number: typeof inv.number === 'string' ? inv.number : null,
        created: num(inv.created) ?? 0,
        total: num(inv.total) ?? 0,
        currency: typeof inv.currency === 'string' ? inv.currency : 'usd',
        status: String(inv.status ?? ''),
        hostedUrl: https(inv.hosted_invoice_url),
        pdfUrl: https(inv.invoice_pdf),
    };
}

/** The card a customer pays with, as shown: brand, last four, expiry. */
/** The payment method Stripe charges: a card's brand, last four and expiry; another method (Link, a bank
 * account) by name only (last4 null). */
export interface CardView { brand: string; last4: string | null; expMonth: number; expYear: number }

const METHOD: Record<string, string> = { link: 'Link', us_bank_account: 'a bank account', sepa_debit: 'a SEPA debit', paypal: 'PayPal' };

export function cardView(pm: any): CardView | null {
    if (!pm || typeof pm !== 'object') return null;
    const c = pm.card;
    if (c && typeof c.last4 === 'string') {
        return { brand: String(c.display_brand ?? c.brand ?? 'card'), last4: c.last4, expMonth: num(c.exp_month) ?? 0, expYear: num(c.exp_year) ?? 0 };
    }
    return typeof pm.type === 'string' && pm.type !== 'card' ? { brand: METHOD[pm.type] ?? pm.type.replace(/_/g, ' '), last4: null, expMonth: 0, expYear: 0 } : null;
}

/** A Stripe list cursor the page may pass back: an invoice id, nothing else. */
export const INVOICE_CURSOR = /^in_[A-Za-z0-9]{1,100}$/;
export const INVOICES_PER_PAGE = 10;

/** The profile and sign-in record, pro:acct:<email> (resources/account.ts). Apart from the entitlement row, which
 * is deleted when no plan is live: a profile outlives a lapse. */
export interface AccountRecord {
    name?: string
    providers?: { email?: string; google?: string }   // YYYY-MM-DD each method last signed this address in
}

export const NAME_MAX = 80;

/** A display name as stored: control characters as spaces, invisible format characters dropped (but the joiners
 * that emoji and Indic scripts need), single-spaced, at most NAME_MAX; '' clears it. */
export function cleanName(raw: unknown): string {
    return String(raw ?? '').replace(/\p{Cc}/gu, ' ').replace(/(?![\u200C\u200D])\p{Cf}/gu, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
}

/** A stored record with anything malformed left out. */
export function parseAccount(raw: unknown): AccountRecord {
    const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, any> : {};
    const out: AccountRecord = {};
    const name = cleanName(r.name);
    if (name) out.name = name;
    const p = r.providers && typeof r.providers === 'object' ? r.providers : {};
    const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
    const providers = { ...(day(p.email) ? { email: p.email } : {}), ...(day(p.google) ? { google: p.google } : {}) };
    if (Object.keys(providers).length) out.providers = providers;
    return out;
}

/** Two entitlement rows as one: each product's part from whichever row runs later. An email change lays the old
 * address's row under what the new one holds by then (a webhook for a moved subscription may have written part). */
export function mergeEntitlementRows(a: unknown, b: unknown, now = Date.now()): EntitlementRow | null {
    const pa = entitlementParts(a, now);
    const pb = entitlementParts(b, now);
    const later = <T extends { expires: string }>(x: T | null, y: T | null) => (!x ? y : !y ? x : Date.parse(y.expires) > Date.parse(x.expires) ? y : x);
    // Pro: the higher tier, then the later; the team, contract and add-ons (sold by invoice, not on a subscription) come
    // along from the other part of the same tier when the kept one has none (a webhook writes a bare part)
    const [x, y] = [pa.pro, pb.pro];
    let pro = !x || !y ? (x ?? y) : RANK[y.tier] !== RANK[x.tier] ? (RANK[y.tier] > RANK[x.tier] ? y : x) : later(x, y);
    const other = pro === x ? y : x;
    if (pro && other && other.tier === pro.tier) {
        // A bare renewal can inherit its invoice details. Distinct seats cannot share
        // team access or add-ons just because their addresses are being merged.
        const differentContract = pro.contract && other.contract && seatKey(pro.contract) !== seatKey(other.contract);
        const differentTeam = SEAT_TIERS.includes(pro.tier) && pro.team && other.team && seatKey(pro.team) !== seatKey(other.team);
        if (!differentContract && !differentTeam) pro = {
            ...pro,
            ...(!pro.team && other.team ? { team: other.team } : {}),
            ...(!pro.contract && other.contract ? { contract: other.contract } : {}),
            ...(!pro.addons?.length && other.addons?.length ? { addons: other.addons } : {}),
        };
    }
    return entitlementRow({ pro, plus: later(pa.plus, pb.plus) });
}
