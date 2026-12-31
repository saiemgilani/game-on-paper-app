// The admin Revenue tab (POST /admin/api/revenue, the owner only). The pure half says what each figure is and is tested in
// test/adminRevenue.test.ts; the DOM half builds every node with textContent. Types only from the server's modules.
import type { StripeCheck } from '../resources/dailyDigest';
import type { RevenueAnswer } from '../resources/revenue';
import { add, byId, el, fill, type Cell } from './adminCustomersTab';
import { easternMonth, type MonthRow } from './revenue';

// The decimals in Stripe's amounts (docs.stripe.com/currencies): two but for these. Not Intl's, which has none for HUF, COP or ISK.
const NO_DECIMALS = /^(bif|clp|djf|gnf|jpy|kmf|krw|mga|pyg|rwf|vnd|vuv|xaf|xof|xpf)$/i;
const THREE_DECIMALS = /^(bhd|jod|kwd|omr|tnd)$/i;

/** An amount in Stripe's minor unit, as money. */
export function amountText(amount: number, currency: string): string {
    const places = NO_DECIMALS.test(currency) ? 0 : THREE_DECIMALS.test(currency) ? 3 : 2;
    try {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount / 10 ** places);
    } catch { return `${(amount / 100).toFixed(2)} ${currency.toUpperCase()}`; }  // a code Intl does not know
}

const monthName = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', year: 'numeric' });
const when = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export const REVENUE_HEAD = ['Month', 'Currency', 'Payments', 'Paid', 'Refunds', 'Disputes', 'Net'];

/** The month table: each currency's months, then its total. */
export function revenueCells(rows: MonthRow[], totals: MonthRow[], thisMonth: string): Cell[][] {
    const line = (r: MonthRow): Cell[] => {
        const less = (v: number | null) => (v === null ? 'not read' : v === 0 ? '0' : amountText(-v, r.currency));
        const name = r.month === 'total' ? 'Total' : monthName.format(new Date(`${r.month}-01T00:00:00Z`)) + (r.month === thisMonth ? ' so far' : '');
        return [r.part ? `${name} (incomplete)` : name, r.currency.toUpperCase(), r.payments.toLocaleString('en-US'), amountText(r.paid, r.currency), less(r.refunds), less(r.disputes),
            r.net === null ? 'not read' : amountText(r.net, r.currency)];
    };
    return totals.flatMap((t) => [...rows.filter((r) => r.currency === t.currency).map(line), line(t)]);
}

type Good<T> = Exclude<T, { error: string } | null>;

/** The sentences under the month table that this result needs. */
export function revenueNotes(r: Good<RevenueAnswer['revenue']>): string[] {
    const out: string[] = [];
    if (r.unread.length) out.push(`${r.unread.join(' ')} No net figure is shown without it.`);
    if (r.capped.length) out.push(`There are more ${r.capped.join(' and ')} than this page reads, so the months marked incomplete are missing some.`);
    if (r.capped.includes('invoices')) out.push('An invoice paid more than 90 days after it was made can be missing from a later month too.');
    for (const h of r.byHand) out.push(`${amountText(h.amount, h.currency)} of the ${h.currency.toUpperCase()} paid, on ${count(h.invoices, 'invoice')}, is not from a plan bought on the site.`);
    if (r.outside) out.push(`${count(r.outside, 'invoice')} ${r.outside === 1 ? 'has' : 'have'} money marked as paid outside Stripe. Check ${r.outside === 1 ? 'it' : 'those'} in Stripe.`);
    return out;
}

/** The sentences about MRR that this result needs. */
export function mrrNotes(m: Good<RevenueAnswer['mrr']>): string[] {
    const out: string[] = [];
    if (m.capped) out.push('There are more subscriptions than this page reads, so MRR is too low.');
    if (m.other) out.push(`${count(m.other, 'active subscription was', 'active subscriptions were')} not bought on the site.`);
    if (m.ending) out.push(`${count(m.ending, 'active subscription is', 'active subscriptions are')} set to end and still counted.`);
    if (m.discounted) out.push(`${count(m.discounted, 'active subscription has', 'active subscriptions have')} a discount that is not taken off.`);
    if (m.paused) out.push(`${count(m.paused, 'subscription is', 'subscriptions are')} paused in Stripe and left out.`);
    if (m.unpriced) out.push(`${count(m.unpriced, 'subscription has', 'subscriptions have')} a price with no fixed amount, which is left out.`);
    return out;
}

const DAY = 86_400_000;

/** When the daily check ran and how far to trust it. */
export function checkLine(c: RevenueAnswer['check'], now: number): string {
    if (!c) return 'The daily check has not run yet. It runs at 09:00 UTC.';
    if (!('at' in c)) return c.error;
    const ran = `Last ran ${when.format(c.at)} ET.`;
    // an hour or two late is a slow cron, not a missed day
    const old = now - c.at > DAY + 2 * 3_600_000 ? ' It has missed a day: it should run every day at 09:00 UTC.' : '';
    if (c.error) return `${ran}${old} It could not finish: ${c.error}`;
    return `${ran}${old} ${count(c.paying, 'subscription')} active or trialing, ${count(c.handMade, 'customer')} with access granted by hand.${c.partial ? ' It could not read everything, so this list may be short.' : ''}`;
}

/** The check's findings, worst first, each with the subscription to open. */
export function checkRows(c: RevenueAnswer['check']): { cells: Cell[]; sub: string }[] {
    if (!c || !('at' in c) || c.error) return [];
    const of = (list: StripeCheck['paidNoAccess'] | undefined, label: string, cls: 'crit' | 'warn') =>
        (list ?? []).map((m) => ({ cells: [m.sub, [{ label, cls }], m.customer ?? '', m.why] as Cell[], sub: m.sub }));
    return [...of(c.paidNoAccess, 'paid, no access', 'crit'), ...of(c.accessNoPayment, 'access, no payment', 'warn'), ...of(c.outOfStep, 'out of step', 'warn')];
}

export function checkEmpty(c: RevenueAnswer['check']): string {
    if (!c || !('at' in c) || c.error) return 'No result to show.';
    return c.partial ? 'None in what was read.' : 'None. Everyone who paid has access, and all access is paid for or granted by hand.';
}

/** The subscription in Stripe's dashboard, or null for anything that isn't a subscription id. */
export const stripeUrl = (sub: string, test: boolean): string | null =>
    (/^sub_\w+$/.test(sub) ? `https://dashboard.stripe.com/${test ? 'test/' : ''}subscriptions/${sub}` : null);

// ---- the DOM half ----

let loaded = false;
let busy = false;

function note(id: string, text: string) {
    const n = byId(id);
    if (n) { n.textContent = text; n.hidden = !text; }
}

function tile(label: string, value: string): HTMLElement {
    const t = el('div', undefined, 'tile');
    add(t, el('span', label), el('b', value));
    return t;
}

/** Right-align a table's columns from `from` on, as the other number columns of the page are. */
function numbers(table: HTMLElement | null, from: number) {
    for (const tr of table?.querySelectorAll('tr') ?? []) [...tr.children].forEach((c, i) => { if (i >= from) c.classList.add('num'); });
}

function render(d: RevenueAnswer) {
    note('rev-test', d.test ? 'Test mode: the site is using a Stripe test key, so nothing here is real money.' : '');
    const { revenue: r, mrr: m, check: c } = d;
    const thisMonth = easternMonth(Date.now() / 1000);

    const tiles: HTMLElement[] = [];
    if (!('error' in m)) {
        const many = m.rows.length > 1;
        for (const x of m.rows) {
            tiles.push(tile(many ? `MRR ${x.currency.toUpperCase()}` : 'MRR', amountText(x.active.amount, x.currency)), tile(many ? `Active ${x.currency.toUpperCase()}` : 'Active subscriptions', String(x.active.subscriptions)));
            if (x.pastDue.subscriptions) tiles.push(tile(`Past due MRR (${count(x.pastDue.subscriptions, 'subscription')})`, amountText(x.pastDue.amount, x.currency)));
        }
        if (!m.rows.length) tiles.push(tile('MRR', 'none yet'));
    }
    byId('rev-tiles')?.replaceChildren(...tiles);
    const mrrSay = byId('rev-mrr-note');
    if (mrrSay) mrrSay.textContent = 'error' in m ? '' : mrrNotes(m).join(' ');

    // one missing key or refused key stops both parts: say it once
    note('rev-note', [...new Set([r, m].flatMap((x) => ('error' in x ? [x.error] : [])))].join(' '));
    const months = byId('t-revenue'), say = byId('rev-month-note');
    if ('error' in r) { fill(months, REVENUE_HEAD, [], 'Not read.'); if (say) say.textContent = ''; }
    else {
        fill(months, REVENUE_HEAD, revenueCells(r.rows, r.totals, thisMonth), 'No payments in the last 12 months.');
        if (r.totals.length) numbers(months, 2);
        if (say) say.textContent = revenueNotes(r).join(' ');
    }

    const checkSay = byId('rev-check-note'), table = byId('t-access');
    if (checkSay) checkSay.textContent = checkLine(c, Date.now());
    const rows = checkRows(c);
    fill(table, ['Subscription', 'Problem', 'Stripe customer', 'What the check found'], rows.map((x) => x.cells), checkEmpty(c));
    table?.querySelectorAll('tbody tr').forEach((tr, i) => {
        const url = rows[i] ? stripeUrl(rows[i].sub, d.test) : null;
        if (!url || !tr.firstElementChild) return;
        const a = el('a', rows[i].sub);
        a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
        tr.firstElementChild.replaceChildren(a);
    });
}

async function load() {
    if (busy) return;
    busy = true;
    const button = byId<HTMLButtonElement>('rev-reload'), say = byId('rev-state');
    if (button) button.disabled = true;
    if (say) say.textContent = 'Reading Stripe…';
    try {
        const d = await fetch('/admin/api/revenue', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
            .then((r) => r.json() as Promise<RevenueAnswer | { ok: false; error?: string }>)
            .catch(() => ({ ok: false as const, error: 'Network error: press Reload to try again.' }));
        if (d.ok) { render(d); loaded = true; }
        else note('rev-note', d.error ?? 'Revenue could not be loaded.');
        if (say) say.textContent = d.ok ? `Read ${when.format(new Date())} ET` : loaded ? 'Showing the last figures read' : '';
    } finally {
        busy = false;
        if (button) button.disabled = false;
    }
}

/** The tab's refresher: reads Stripe once per visit, then on Reload. The 45-second timer asks again only while no read has worked. */
export async function refreshRevenue(): Promise<void> {
    if (!loaded) await load();
}

export function wireRevenue() {
    const button = byId<HTMLButtonElement>('rev-reload');
    if (!button || button.dataset.wired) return;
    button.dataset.wired = '1';
    button.addEventListener('click', () => void load());
}
