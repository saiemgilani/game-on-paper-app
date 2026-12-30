// The admin Customers tab: the client half, and the shapes /admin/api/customers answers with. The row builders are
// pure (test/adminCustomers.test.ts); refreshCustomers and wireCustomers connect them to the API. Everything
// reaches the DOM as text (textContent), never markup: an address or a Stripe message is a stranger's text.

import type { SubscriptionView } from './account';
import { PRO_ADDONS } from './entitlements';
import { seatNote, type Seat } from './seatRecord';

export const CUSTOMER_PAGE_SIZE = 50;

export type CustomerRow = {
    email: string;
    /** the live tier, 'expired', or 'unreadable' (the row's read failed) */
    tier: string;
    /** when the live tier's access ends (the stored row's `expires` can be an earlier part's) */
    access?: string | null;
    /** the stored row (pro:ent), expired or not */
    entitlement: Record<string, any> | null;
    subs: Record<string, SubscriptionView>;
    /** subscription id -> why it is held (a refund or a dispute) */
    holds: Record<string, string>;
    /** the last day each method signed them in (pro:acct) */
    providers: { email?: string; google?: string };
    firstSeen: string | null;
    lastSignIn: string | null;
    failed7d: number;
};
export type SignInRow = {
    /** who: the address the attempt gave (null: none valid); email: the same, when it is a customer's */
    ts: string; who?: string | null; email?: string | null; step: string; method: string; ok: boolean
    reason: string | null; ip_net: string | null
};
/** null `signin`: the API host or its database did not answer. `setup` false: python/sql/2026-12-11_signin_log.sql is not applied. */
export type CustomerListing = {
    ok: true; total: number; capped: boolean; holdsPartial?: boolean; counts: Record<string, number>; matched: number; page: number; pages: number
    rows: CustomerRow[];
    /** every Program and Agency seat among the customers read, by contract; `seatsUnread` rows could not be read */
    seats: Seat[]; seatsUnread: number;
    signin: { setup: boolean; week: { step: string; method: string; ok: boolean; n: number }[]; recent: SignInRow[] } | null
};
export type CustomerDetail = {
    ok: true; email: string; tier: string | null; entitlement: Record<string, any> | null
    subs: Record<string, SubscriptionView>; holds: Record<string, string>
    name: string | null; providers: { email?: string; google?: string }
    /** Stripe customer ids */
    customers: string[];
    events: { id: string; at: number | null; text: string }[];
    signin: { setup: boolean; firstSeen: string | null; signins: SignInRow[]; errors: { ts: string; service: string; level: string; message: string; path: string | null }[] } | null
};

export type Pill = { label: string; cls: 'good' | 'warn' | 'crit' | 'muted' };
export type Cell = string | Pill[];

/** A date from an ISO or HTTP date string, or from Stripe's Unix seconds. */
const date = (v: unknown): Date | null => {
    if (v == null || v === '') return null;
    const d = new Date(typeof v === 'number' ? v * 1000 : String(v));
    return Number.isNaN(d.getTime()) ? null : d;
};
const day = (v: unknown) => date(v)?.toISOString().slice(0, 10) ?? '—';
const stamp = (v: unknown) => date(v)?.toISOString().slice(0, 16).replace('T', ' ') ?? '—';

const ENDED = new Set(['canceled', 'unpaid', 'incomplete_expired']);
const SUB_CLS: Record<string, Pill['cls']> = { active: 'good', trialing: 'good', past_due: 'warn', incomplete: 'warn', paused: 'warn' };

/** One subscription as a pill: its plan and state, the date a cancellation ends it, and its hold. */
export function subscriptionPill(v: SubscriptionView, hold?: string): Pill {
    const ends = v.cancelAt ?? (v.cancelAtPeriodEnd ? v.periodEnd : null);
    const label = `${v.plan ?? 'no plan'} ${v.status || 'unknown'}${ends && !ENDED.has(v.status) ? `, ends ${day(ends)}` : ''}${hold ? ` · held: ${hold}` : ''}`;
    return { label, cls: hold || ENDED.has(v.status) ? 'crit' : SUB_CLS[v.status] ?? 'warn' };
}

export const CUSTOMER_HEAD = ['Customer', 'Tier', 'Access to', 'Stripe', 'First seen', 'Last sign-in'];

/** One customer as the list's cells: address, tier and extras, expiry, subscriptions, first seen, last sign-in. */
export function customerCells(r: CustomerRow): Cell[] {
    const e = r.entitlement ?? {};
    const extras = [...(Array.isArray(e.addons) ? e.addons : []), ...(e.team ? [`team ${e.team}`] : []), ...(e.contract ? [`contract ${e.contract}`] : []), ...(e.plusExpires ? [`plus to ${day(e.plusExpires)}`] : [])];
    const tier: Pill[] = [r.tier === 'expired' ? { label: `${e.tier ?? 'no tier'} (expired)`, cls: 'crit' } : { label: r.tier, cls: r.tier === 'unreadable' ? 'warn' : 'good' }];
    if (extras.length) tier.push({ label: extras.join(', '), cls: 'muted' });
    // subscriptions still running, or held; a customer with only ended ones shows the newest of them
    const subs = Object.entries(r.subs);
    const current = subs.filter(([id, v]) => !ENDED.has(v.status) || r.holds[id]);
    const ended = subs.sort((a, b) => (b[1].periodEnd ?? 0) - (a[1].periodEnd ?? 0)).slice(0, 1);
    const stripe: Pill[] = (current.length ? current : ended).map(([id, v]) => subscriptionPill(v, r.holds[id]));
    const [method, last] = Object.entries(r.providers).sort((a, b) => String(b[1]).localeCompare(String(a[1])))[0] ?? [];
    // the account's own record, unless the log has a later one (the account write can fail; the log still gets its row)
    const logged = day(r.lastSignIn);
    const signIn: Pill[] = [{ label: last && !(r.lastSignIn && logged > String(last)) ? `${last} (${method})` : logged, cls: 'muted' }];
    if (r.failed7d > 0) signIn.push({ label: `${r.failed7d} failed in 7 days`, cls: 'warn' });
    return [r.email, tier, day(r.access ?? e.expires), stripe.length ? stripe : [{ label: 'none (entered by hand)', cls: 'muted' }], day(r.firstSeen), signIn];
}

export const SEAT_HEAD = ['Held by', 'Contract', 'School or agency', 'Tier', 'Access to', 'Active add-ons'];
/** One seat: who holds it, under which contract. */
export function seatCells(s: Seat): Cell[] {
    const access: Cell = s.live ? day(s.expires) : date(s.expires)
        ? [{ label: `ended ${day(s.expires)}`, cls: 'crit' }]
        : [{ label: 'inactive, end date unknown', cls: 'warn' }];
    return [s.email, s.contract || [{ label: 'none recorded', cls: 'warn' }], s.team || '—', s.tier,
        access, s.addons ? s.addons.join(', ') || '—' : 'Unknown'];
}
/** What the seat record says above its table, with what it could not cover. */
export function seatsNote(d: Pick<CustomerListing, 'seats' | 'seatsUnread' | 'capped'>): string {
    const unknown = d.seats.filter(s => s.live && !s.addons).length;
    return [
        seatNote(d.seats),
        unknown ? `Add-on details are unknown for ${unknown} active ${unknown === 1 ? 'seat' : 'seats'}.` : '',
        d.seatsUnread ? `${d.seatsUnread} stored ${d.seatsUnread === 1 ? 'row' : 'rows'} could not be read, so a seat may be missing here.` : '',
        d.capped ? 'The list is capped, so a seat past it is not shown.' : '',
    ].filter(Boolean).join(' ');
}

const SIGNIN_HEAD = ['When (UTC)', 'Customer', 'Step', 'Method', 'Result', 'Network'];
/** Failures that are the site's, not the visitor's. */
const OURS = new Set(['error', 'send-failed', 'not-configured']);

/** What the list could not cover, said above it ('' when it covered everything). */
export function listNote(d: Pick<CustomerListing, 'capped' | 'holdsPartial' | 'total'>): string {
    return [
        d.capped ? `Showing the first ${d.total} customers by address: the list is capped (pages/admin/api/customers.ts READ_CAP).` : '',
        d.holdsPartial ? 'Not every hold on this page was read (HOLD_READS): open a customer to see theirs.' : '',
    ].filter(Boolean).join(' ');
}

/** One sign-in attempt. `customer` false leaves the address out (one customer's own list). `capped`: the list did not
 * read every customer, so an address not among them is unmatched, not proven a stranger. */
export function signInCells(s: SignInRow, customer = true, capped = false): Cell[] {
    const result: Pill = s.ok ? { label: s.step === 'request' ? 'link sent' : 'signed in', cls: 'good' }
        : { label: s.reason ?? 'failed', cls: OURS.has(s.reason ?? '') ? 'crit' : 'warn' };
    return [stamp(s.ts), ...(customer ? [s.email ?? (s.who ? `${s.who} (${capped ? 'unmatched' : 'not a customer'})` : 'no address')] : []),
        s.step === 'request' ? 'link request' : 'sign-in', s.method, [result], s.ip_net ?? '—'];
}

/** The sign-in log's state in a sentence: unreachable, not set up, or the week's totals. */
export function signInNote(s: CustomerListing['signin']): string {
    if (!s) return 'The API host or its database did not answer, so first-seen dates and sign-in attempts are not shown.';
    if (!s.setup) return 'The sign-in log is not set up: apply python/sql/2026-12-11_signin_log.sql to the database. Until then first-seen dates and attempts are not recorded.';
    const n = (step: string, ok: boolean) => s.week.filter((w) => w.step === step && w.ok === ok).reduce((a, w) => a + w.n, 0);
    return `Last 7 days: ${n('signin', true)} sign-ins, ${n('signin', false)} failed; ${n('request', true)} links sent, ${n('request', false)} link requests refused.`;
}

// ---- the DOM half ----

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
}

/** appendChild for several children and text (the Worker's types shadow the DOM's variadic `append`). */
export function add(parent: HTMLElement, ...kids: (HTMLElement | string)[]) {
    for (const k of kids) parent.appendChild(typeof k === 'string' ? document.createTextNode(k) : k);
}

function cell(c: Cell): HTMLTableCellElement {
    if (typeof c === 'string') return el('td', c);
    const td = el('td');
    for (const p of c) add(td, el('span', p.label, p.cls === 'muted' ? 'admin-muted' : `pill ${p.cls}`), ' ');
    return td;
}

/** Fill a table from cells; `open` makes each row's first cell a button that opens that customer (the first column
 * stays on screen at any width, where a last one scrolls away on a phone). */
export function fill(table: HTMLElement | null, head: string[], rows: Cell[][], empty: string, open?: (string | null)[]) {
    if (!table) return;
    const thead = el('thead'), htr = el('tr'), tbody = el('tbody');
    for (const h of head) htr.appendChild(el('th', h));
    thead.appendChild(htr);
    rows.forEach((r, i) => {
        const tr = el('tr');
        r.forEach((c, j) => {
            const td = cell(c);
            if (j === 0) td.classList.add('mono');
            if (j === 0 && open?.[i]) {
                const b = el('button', td.textContent ?? '', 'btn btn-link btn-sm p-0 mono');
                b.type = 'button';
                b.dataset.cust = open[i]!;
                td.replaceChildren(b);
            }
            tr.appendChild(td);
        });
        tbody.appendChild(tr);
    });
    if (!rows.length) { const td = el('td', empty, 'admin-muted'); td.colSpan = head.length; tbody.appendChild(el('tr')).appendChild(td); }
    table.replaceChildren(thead, tbody);
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const view = { page: 1, pages: 1, q: '', tier: '' };
let loaded = false;
// the latest list and customer asked for: an answer to an earlier ask is dropped, so it cannot replace a newer one
let listAsk = 0, detailAsk = 0;

/** Load the list. Not on the page's 45-second timer: every load reads each entitlement row, so it runs when the
 * tab first opens and when the owner filters or pages (`force`). A first load that fails is not retried by the
 * timer either: Show asks again. */
export async function refreshCustomers(force = false): Promise<void> {
    if (loaded && !force) return;
    loaded = true;
    const ask = ++listAsk;
    // a POST: the filter may hold part of an address, which stays out of URLs
    const d = await fetch('/admin/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: view.page, q: view.q, tier: view.tier }) }).then((r) => r.json() as Promise<CustomerListing | { ok: false; error?: string }>)
        .catch(() => ({ ok: false as const, error: 'the customer list could not be loaded' }));
    if (ask !== listAsk) return;
    const note = byId('cust-note');
    if (!d.ok) {
        if (note) { note.textContent = d.error ?? 'unavailable'; note.hidden = false; }
        return;
    }
    view.page = d.page;
    view.pages = d.pages;
    if (note) {
        note.textContent = listNote(d);
        note.hidden = !note.textContent;
    }
    const tiles = byId('cust-tiles');
    if (tiles) {
        tiles.replaceChildren(...[['Customers', d.total] as const, ...Object.entries(d.counts).sort()].map(([k, n]) => {
            const t = el('div', undefined, 'tile');
            add(t, el('span', k), el('b', String(n)));
            return t;
        }));
    }
    // the filter offers the tiers that have customers, keeping the one chosen
    const tiers = byId('cust-tier') as (HTMLElement & { value: string }) | null;
    if (tiers) {
        tiers.replaceChildren(...['', ...new Set([...Object.keys(d.counts).sort(), view.tier].filter(Boolean))].map((t) => {
            const o = el('option', t || 'every tier');
            o.value = t;
            return o;
        }));
        tiers.value = view.tier;
    }
    fill(byId('t-customers'), CUSTOMER_HEAD, d.rows.map(customerCells), 'No customers match.', d.rows.map((r) => r.email));
    const page = byId('cust-page');
    if (page) page.textContent = `page ${d.page} of ${d.pages} · ${d.matched} of ${d.total} customers`;
    const prev = byId<HTMLButtonElement>('cust-prev'), next = byId<HTMLButtonElement>('cust-next');
    if (prev) prev.disabled = d.page <= 1;
    if (next) next.disabled = d.page >= d.pages;
    // Older listings can carry duplicate, retired or unsorted add-ons.
    // Keep unknown distinct from none and compare exactly what we display.
    const seats = d.seats.map(s => ({
        ...s,
        addons: !s.live ? [] : Array.isArray(s.addons)
            ? PRO_ADDONS.filter(addon => s.addons?.includes(addon)) : undefined,
    }));
    const seatSummary = byId('seat-note');
    if (seatSummary) seatSummary.textContent = seatsNote({ ...d, seats });
    fill(byId('t-seats'), SEAT_HEAD, seats.map(seatCells), 'No Program or Agency seats yet.', seats.map(s => s.email));
    const log = byId('cust-log-note');
    if (log) log.textContent = signInNote(d.signin);
    fill(byId('t-signins'), SIGNIN_HEAD, (d.signin?.recent ?? []).map((s) => signInCells(s, true, d.capped)), 'No sign-in attempts recorded yet.');
}

function section(box: HTMLElement, title: string, head: string[], rows: Cell[][], empty: string) {
    box.appendChild(el('h6', title, 'admin-label'));
    const wrap = el('div', undefined, 'twrap'), table = el('table', undefined, 'table table-sm mb-0');
    fill(table, head, rows, empty);
    wrap.appendChild(table);
    box.appendChild(wrap);
}

/** One customer's card: the row, Stripe's view, stored webhook events, sign-ins and errors. */
function showCustomer(box: HTMLElement, d: CustomerDetail) {
    box.replaceChildren();
    const head = el('p', undefined, 'mb-1');
    add(head, el('b', d.email, 'mono'), ' ', el('span', d.tier ?? 'no entitlement', d.tier === 'unreadable' ? 'pill warn' : d.tier && d.tier !== 'expired' ? 'pill good' : 'pill crit'));
    box.appendChild(head);
    const facts: [string, string][] = [
        ['Entitlement row', d.entitlement ? JSON.stringify(d.entitlement) : d.tier === 'unreadable' ? 'unreadable: KV did not answer' : 'none'],
        ['Name on the account', d.name ?? '—'],
        ['Last sign-in by method', Object.entries(d.providers).map(([m, on]) => `${m} ${on}`).join(', ') || '—'],
        ['First seen', d.signin?.setup ? day(d.signin.firstSeen) : '—'],
    ];
    for (const [k, v] of facts) { const row = el('div', undefined, 'kv'); add(row, el('span', k), el('b', v)); box.appendChild(row); }
    if (d.customers.length) {
        const row = el('div', undefined, 'kv');
        const links = el('b');
        for (const id of d.customers) {
            const a = el('a', id);
            a.href = `https://dashboard.stripe.com/customers/${encodeURIComponent(id)}`;
            a.rel = 'noreferrer';
            a.target = '_blank';
            add(links, a, ' ');
        }
        add(row, el('span', 'Stripe customer'), links);
        box.appendChild(row);
    }
    section(box, 'Subscriptions', ['Subscription', 'State', 'Period ends'],
        Object.entries(d.subs).map(([id, v]) => [id, [subscriptionPill(v, d.holds[id])], day(v.periodEnd)]), 'No Stripe subscription: this entitlement was entered by hand.');
    section(box, 'Webhook events · 30 days', ['When (UTC)', 'Event'],
        d.events.map((e) => [e.at === null ? '—' : stamp(new Date(e.at).toISOString()), e.text]), 'No stored Stripe events for this customer.');
    const none = !d.signin ? 'The API host or its database did not answer.' : !d.signin.setup ? 'The sign-in log is not set up.' : '';
    section(box, 'Sign-in attempts', SIGNIN_HEAD.filter((h) => h !== 'Customer'), (d.signin?.signins ?? []).map((s) => signInCells(s, false)), none || 'No attempts recorded.');
    section(box, 'Errors while signed in · 30 days', ['When (UTC)', 'Where', 'Message', 'Path'],
        (d.signin?.errors ?? []).map((e) => [stamp(e.ts), e.service, e.message, e.path ?? '—']), !d.signin ? none : 'No errors recorded.');
    box.hidden = false;
}

async function openCustomer(email: string) {
    const say = byId('cust-result'), box = byId('cust-detail');
    if (say) say.textContent = 'loading…';
    const ask = ++detailAsk;
    const d = await fetch('/admin/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) })
        .then((r) => r.json() as Promise<CustomerDetail | { ok: false; error?: string }>).catch(() => ({ ok: false as const, error: 'network error: try again' }));
    if (ask !== detailAsk) return;
    if (say) say.textContent = d.ok ? '' : d.error ?? 'failed';
    if (!d.ok || !box) return;
    showCustomer(box, d);
    box.scrollIntoView({ block: 'nearest' });
}

/** Hook up the filter, the pager, the addresses that open a customer and the one-customer form (once). */
export function wireCustomers() {
    const filter = byId<HTMLFormElement>('cust-filter');
    if (!filter || filter.dataset.wired) return;
    filter.dataset.wired = '1';
    const go = (page: number) => { view.page = page; refreshCustomers(true).catch(() => {}); };
    filter.addEventListener('submit', (e) => {
        e.preventDefault();
        const fd = new FormData(filter);
        view.q = String(fd.get('q') ?? '').trim();
        view.tier = String(fd.get('tier') ?? '');
        go(1);
    });
    byId('cust-prev')?.addEventListener('click', () => go(view.page - 1));
    byId('cust-next')?.addEventListener('click', () => go(view.page + 1));
    for (const id of ['t-customers', 't-seats']) byId(id)?.addEventListener('click', (e) => {
        const b = (e.target as HTMLElement).closest('button[data-cust]') as HTMLButtonElement | null;
        if (b) openCustomer(b.dataset.cust!).catch(() => {});
    });
    byId<HTMLFormElement>('cust-lookup')?.addEventListener('submit', (e) => {
        e.preventDefault();
        openCustomer(String(new FormData(e.target as HTMLFormElement).get('email') ?? '')).catch(() => {});
    });
}
