// The sums behind the admin Revenue tab (resources/revenue.ts reads Stripe, utils/adminRevenueTab.ts draws them).
// Everything here is pure and works on Stripe's objects as the API returns them. Amounts stay in the currency's
// minor unit (cents) and two currencies are never added together.

/** The months the tab covers, this one included. */
export const REVENUE_MONTHS = 12;

export type MonthRow = {
    /** 'YYYY-MM' in Eastern time */
    month: string;
    currency: string;
    payments: number;
    paid: number;
    /** money sent back in this month; null when Stripe's refunds could not be read */
    refunds: number | null;
    /** money banks took back for disputes in this month, less what they returned; null when unread */
    disputes: number | null;
    /** paid less refunds less disputes; null while either is unread, so a gross figure never passes for a net one */
    net: number | null;
    /** a page cap left out payments, refunds or disputes of this month */
    part: boolean;
};
export type CurrencyNote = { currency: string; invoices: number; amount: number };
export type Mrr = {
    currency: string;
    active: { subscriptions: number; amount: number };
    pastDue: { subscriptions: number; amount: number };
};
export type MrrResult = {
    rows: Mrr[];
    /** of the active subscriptions: how many are set to end, and how many have a discount */
    ending: number;
    discounted: number;
    /** active subscriptions that were not bought on the site: the Stripe account may hold others */
    other: number;
    /** active or past-due subscriptions whose collection is paused: Stripe keeps them active and bills nothing, so they are left out */
    paused: number;
    /** subscriptions with a price that has no fixed amount (metered or tiered): that price is left out */
    unpriced: number;
};

const month = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' });
/** The Eastern month of a Unix time in seconds, as 'YYYY-MM'. */
export function easternMonth(sec: number): string {
    const p = Object.fromEntries(month.formatToParts(sec * 1000).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}`;
}

/** The `n` months that end with the month of `now` (ms), oldest first. */
export function monthsTo(now: number, n = REVENUE_MONTHS): string[] {
    const [y, m] = easternMonth(now / 1000).split('-').map(Number);
    return Array.from({ length: n }, (_, i) => new Date(Date.UTC(y, m - n + i, 1)).toISOString().slice(0, 7));
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const cur = (v: unknown): string => (typeof v === 'string' && v ? v.toLowerCase() : 'usd');

/** Refunds that sent no money back: Stripe's failed and canceled ones, and one still waiting for the customer or for our balance to cover it. */
const NOT_SENT = new Set(['failed', 'canceled', 'requires_action']);
const sent = (r: any): boolean => !NOT_SENT.has(r?.status) && !(r?.status === 'pending' && r.pending_reason === 'insufficient_funds');
/** Disputes that took no money, or gave it back: inquiries, won, prevented and refunded ones. */
const KEPT = new Set(['warning_needs_response', 'warning_under_review', 'warning_closed', 'won', 'prevented', 'charge_refunded']);

/**
 * What a dispute moved, by the time it moved. Stripe lists the withdrawal and any return as balance transactions,
 * so a dispute on a refunded charge takes off only what was really taken. Those are in the account's own currency:
 * when it isn't the dispute's, the disputed amount stands in for each, on its own day. With no list to go by, the
 * disputed amount counts by status, on the day the dispute opened.
 */
export function disputeMoves(d: any): { at: number; amount: number }[] {
    const txns: any[] | null = Array.isArray(d?.balance_transactions) ? d.balance_transactions : null;
    if (txns?.every((t) => t && typeof t === 'object')) {
        return txns.map((t) => ({ at: num(t.created), amount: cur(t.currency) === cur(d.currency) ? -num(t.amount) : -Math.sign(num(t.amount)) * num(d.amount) }));
    }
    return KEPT.has(d?.status) ? [] : [{ at: num(d?.created), amount: num(d?.amount) }];
}

/** When an invoice was paid. */
const paidAt = (inv: any): number => num(inv?.status_transitions?.paid_at) || num(inv?.created);

/** Whether an invoice is for a plan bought on the site: Checkout writes `gop_email` on the subscription. */
const fromSite = (inv: any): boolean => !!inv?.parent?.subscription_details?.metadata?.gop_email;

export type RevenueInput = {
    invoices: any[];
    /** null: Stripe's list could not be read */
    refunds: any[] | null;
    disputes: any[] | null;
    /** the oldest object read (seconds) of each list that hit its page cap */
    cappedAt: number[];
};

/** Month by month and currency by currency, newest first, from the first month with any money in it. */
export function monthlyRevenue(o: RevenueInput, now: number): { rows: MonthRow[]; totals: MonthRow[]; byHand: CurrencyNote[]; outside: number } {
    const months = monthsTo(now);
    const inWindow = new Set(months);
    type Sum = { payments: number; paid: number; refunds: number; disputes: number };
    const sums = new Map<string, Map<string, Sum>>();
    const at = (currency: string, m: string): Sum => {
        const byMonth = sums.get(currency) ?? new Map<string, Sum>();
        sums.set(currency, byMonth);
        const s = byMonth.get(m) ?? { payments: 0, paid: 0, refunds: 0, disputes: 0 };
        byMonth.set(m, s);
        return s;
    };
    const hand = new Map<string, CurrencyNote>();
    let outside = 0;
    for (const inv of o.invoices) {
        const m = easternMonth(paidAt(inv));
        if (inv?.status !== 'paid' || !inWindow.has(m)) continue;
        if (num(inv.amount_paid_off_stripe) > 0) outside++;
        // a free period or one covered by the customer's credit is a paid invoice with no payment
        if (num(inv.amount_paid) <= 0) continue;
        const c = cur(inv.currency), s = at(c, m);
        s.payments++;
        s.paid += inv.amount_paid;
        if (!fromSite(inv)) {
            const h = hand.get(c) ?? { currency: c, invoices: 0, amount: 0 };
            hand.set(c, { currency: c, invoices: h.invoices + 1, amount: h.amount + inv.amount_paid });
        }
    }
    for (const r of o.refunds ?? []) {
        const m = easternMonth(num(r?.created));
        if (inWindow.has(m) && sent(r) && num(r?.amount) > 0) at(cur(r.currency), m).refunds += r.amount;
    }
    for (const d of o.disputes ?? []) {
        for (const v of disputeMoves(d)) {
            const m = easternMonth(v.at);
            if (inWindow.has(m) && v.amount) at(cur(d.currency), m).disputes += v.amount;
        }
    }

    // a capped list was read newest first, so what it left out is in the oldest month it reached or before it
    const short = o.cappedAt.length ? easternMonth(Math.max(...o.cappedAt)) : '';
    const row = (month: string, currency: string, s: Sum, part: boolean): MonthRow => {
        const refunds = o.refunds ? s.refunds : null, disputes = o.disputes ? s.disputes : null;
        return { month, currency, payments: s.payments, paid: s.paid, refunds, disputes, net: refunds === null || disputes === null ? null : s.paid - refunds - disputes, part };
    };
    const rows: MonthRow[] = [], totals: MonthRow[] = [];
    for (const currency of [...sums.keys()].sort()) {
        const byMonth = sums.get(currency)!;
        const first = months.findIndex((m) => byMonth.has(m));
        const zero: Sum = { payments: 0, paid: 0, refunds: 0, disputes: 0 };
        const mine = months.slice(first).map((m) => row(m, currency, byMonth.get(m) ?? zero, m <= short));
        rows.push(...mine.reverse());
        const all = [...byMonth.values()].reduce((a, s) => ({ payments: a.payments + s.payments, paid: a.paid + s.paid, refunds: a.refunds + s.refunds, disputes: a.disputes + s.disputes }), zero);
        totals.push(row('total', currency, all, !!short));
    }
    return { rows, totals, byHand: [...hand.values()], outside };
}

const PER_MONTH: Record<string, number> = { day: 365 / 12, week: 52 / 12, month: 1, year: 1 / 12 };

/** What a subscription's list prices come to in a month, by currency: a yearly price counts as a twelfth. */
export function monthlyValue(sub: any): { amounts: Map<string, number>; unpriced: boolean } {
    const amounts = new Map<string, number>();
    let unpriced = false;
    for (const item of Array.isArray(sub?.items?.data) ? sub.items.data : []) {
        const p = item?.price, r = p?.recurring;
        const unit = typeof p?.unit_amount === 'number' ? p.unit_amount : Number(p?.unit_amount_decimal ?? NaN);
        const per = PER_MONTH[r?.interval];
        if (!per || !Number.isFinite(unit) || r.usage_type === 'metered') { unpriced = true; continue; }
        const c = cur(p.currency);
        amounts.set(c, (amounts.get(c) ?? 0) + (unit * (typeof item.quantity === 'number' ? item.quantity : 1) * per) / (num(r.interval_count) || 1));
    }
    return { amounts, unpriced };
}

/** MRR: every active subscription at its list price. Past-due ones are counted apart; trials are in neither. */
export function monthlyRecurring(subs: any[]): MrrResult {
    const rows = new Map<string, Mrr>();
    const out: MrrResult = { rows: [], ending: 0, discounted: 0, other: 0, paused: 0, unpriced: 0 };
    for (const s of subs) {
        const kind = s?.status === 'active' ? 'active' : s?.status === 'past_due' ? 'pastDue' : null;
        if (!kind) continue;
        if (s.pause_collection) { out.paused++; continue; }
        const v = monthlyValue(s);
        if (v.unpriced) out.unpriced++;
        if (kind === 'active' && (s.cancel_at_period_end || s.cancel_at)) out.ending++;
        if (kind === 'active' && Array.isArray(s.discounts) && s.discounts.length) out.discounted++;
        if (kind === 'active' && !s.metadata?.gop_email) out.other++;
        for (const [currency, amount] of v.amounts) {
            if (amount <= 0) continue;
            const r = rows.get(currency) ?? { currency, active: { subscriptions: 0, amount: 0 }, pastDue: { subscriptions: 0, amount: 0 } };
            r[kind].subscriptions++;
            r[kind].amount += amount;
            rows.set(currency, r);
        }
    }
    // rounded once, at the end: twelve yearly plans at 55.00 a year are 55.00 a month
    out.rows = [...rows.values()].sort((a, b) => a.currency.localeCompare(b.currency)).map((r) => ({
        currency: r.currency,
        active: { ...r.active, amount: Math.round(r.active.amount) },
        pastDue: { ...r.pastDue, amount: Math.round(r.pastDue.amount) },
    }));
    return out;
}
