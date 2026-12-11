import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { isAdminOwner } from '../../../utils/adminAuth';
import { holdReason } from '../../../utils/billing';
import { capRequest, tooLarge } from '../../../utils/feedback';
import { activeStoredEntitlement, customerKey, isEmail, normalizeEmail } from '../../../utils/pro';
import { apiHeaders } from '../../../utils/telemetry';
import { CUSTOMER_PAGE_SIZE, type CustomerDetail, type CustomerListing, type CustomerRow } from '../../../utils/adminCustomersTab';
import type { AccountRecord, SubscriptionView } from '../../../utils/account';
import { readAccount, readSubscriptionViews } from '../../../resources/account';
import { readCustomer, readHold } from '../../../resources/billing';

export const prerender = false;

// The Customers tab's API (utils/adminCustomersTab.ts). The owner only (utils/adminAuth.ts isAdminOwner); it reads
// and changes nothing, so it writes no audit row. Customer state is the SESSION KV's (pro:ent, bill:subs, bill:hold,
// bill:evt, pro:acct, pro:cust); first-seen dates, sign-ins and errors come from Postgres through the API host
// (python/gop_routes.py _customers / _customer), keyed by customerKey so no address leaves the Worker.
//   POST json {page?, q?, tier?}  -> CustomerListing: counts by tier, one page of customers, the latest sign-in attempts
//   POST json {email}             -> CustomerDetail: one customer's row, subscriptions, holds, webhook events, sign-ins, errors
// An address, or the part of one typed into the filter, travels in the body, never a URL, so it reaches no request log.
const NO_STORE = { 'Cache-Control': 'no-store' };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });
const kv = (): KVNamespace => (env as any).SESSION;

// ponytail: the counts read every entitlement row, one KV get each, and a Worker request gets 1,000 subrequests.
// Past READ_CAP customers the listing covers the first READ_CAP by address and says so (`capped`). The upgrade is
// tier and expiry as KV metadata on the row, which the key listing returns without a read.
export const READ_CAP = 700;
/** Hold rows read for one page of the list: with READ_CAP it keeps a load under Workers' 1,000 subrequests. */
export const HOLD_READS = 150;
// ponytail: an event stored before its key carried metadata (2026-12), or one whose object names no customer (a
// dispute), is matched on the ids in its text, newest LEGACY_READS only. Drop the cap's first reason 30 days on.
const LEGACY_READS = 150;

type Key = { name: string; metadata?: unknown; expiration?: number };

async function listKeys(prefix: string, max: number): Promise<Key[]> {
    const out: Key[] = [];
    let cursor: string | undefined;
    do {
        const page = await kv().list({ prefix, cursor });
        out.push(...page.keys);
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor && out.length < max);
    return out.slice(0, max);
}

async function inChunks<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 50): Promise<R[]> {
    const out: R[] = [];
    for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
    return out;
}

/** One of the API host's admin reads; null when it can't be reached (the tab says so and shows the KV half). */
async function py(name: string, who: string): Promise<any | null> {
    try {
        const r = await fetch(`${getSecret('PYTHON_HTTP_URL') || 'http://python:5000'}/gop/admin/${name}?who=${who}`, {
            headers: { 'X-GOP-Key': getSecret('GOP_INGEST_KEY') ?? '', ...apiHeaders(getSecret('GOP_ORIGIN_KEY')) },
            signal: AbortSignal.timeout(10_000),
        });
        return r.ok ? await r.json() : null;
    } catch { return null; }
}

const obj = (v: unknown): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : null);
/** The API host answered and could read its database (`setup` is null when it could not: python _signin_setup). */
const answered = (log: any): log is { setup: boolean; [k: string]: any } => typeof log?.setup === 'boolean';
// a KV read that fails shows as nothing stored, on that one customer, never as a failed page
const subsOf = (email: string) => readSubscriptionViews(email).catch(() => ({} as Record<string, SubscriptionView>));
const accountOf = (email: string) => readAccount(email).catch(() => ({} as AccountRecord));

async function listing(ask: Record<string, any>): Promise<Response> {
    const now = Date.now();
    const keys = await listKeys('pro:ent:', READ_CAP + 1);
    const emails = keys.slice(0, READ_CAP).map((k) => k.name.slice('pro:ent:'.length));
    // undefined: the read failed, which is not the same as a row that has expired
    const raws = await inChunks(emails, (e) => kv().get(`pro:ent:${e}`, 'json').catch(() => undefined));
    const all = emails.map((email, i) => {
        const active = raws[i] === undefined ? null : activeStoredEntitlement(raws[i], now);
        // `access`: the live tier's own expiry (Plus can outlast the Pro part it came with), else the stored one
        return { email, raw: obj(raws[i]), tier: raws[i] === undefined ? 'unreadable' : active?.tier ?? 'expired', access: active?.expires ?? obj(raws[i])?.expires ?? null };
    });
    const counts: Record<string, number> = {};
    for (const c of all) counts[c.tier] = (counts[c.tier] ?? 0) + 1;

    const q = String(ask.q ?? '').trim().toLowerCase().slice(0, 100);
    const tier = String(ask.tier ?? '');
    const matched = all.filter((c) => (!q || c.email.includes(q)) && (!tier || c.tier === tier));
    const pages = Math.max(1, Math.ceil(matched.length / CUSTOMER_PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, Number.parseInt(String(ask.page ?? 1), 10) || 1));
    const shown = matched.slice((page - 1) * CUSTOMER_PAGE_SIZE, page * CUSTOMER_PAGE_SIZE);

    // holds are keyed by subscription: one listing says which of this page's subscriptions to read. A listing
    // that failed or was cut at 1,000 is not the whole index, so then every shown subscription is read.
    // ponytail: HOLD_READS rows a page; past it the later rows show no hold here (the customer's own page reads all).
    const holdKeys = await listKeys('bill:hold:', 1000).catch(() => null);
    const held = holdKeys && holdKeys.length < 1000 ? new Set(holdKeys.map((k) => k.name.slice('bill:hold:'.length))) : null;
    let holdReads = 0;
    const rows: CustomerRow[] = await Promise.all(shown.map(async (c) => {
        const [subs, account, who] = await Promise.all([
            subsOf(c.email), accountOf(c.email), customerKey(c.email),
        ]);
        const holds: Record<string, string> = {};
        for (const id of Object.keys(subs).filter((s) => !held || held.has(s))) {
            if (++holdReads > HOLD_READS) break;
            const reason = holdReason(await readHold(id).catch(() => null));
            if (reason) holds[id] = reason;
        }
        return { email: c.email, who, tier: c.tier, access: c.access, entitlement: c.raw, subs, holds, providers: account.providers ?? {}, firstSeen: null, lastSignIn: null, failed7d: 0 };
    }));

    const log = await py('customers', rows.map((r) => r.who).join(','));
    const byWho = new Map(rows.map((r) => [r.who, r]));
    for (const s of log?.seen ?? []) { const r = byWho.get(s.who); if (r) r.firstSeen = s.first_seen ?? null; }
    for (const s of log?.signins ?? []) { const r = byWho.get(s.who); if (r) { r.lastSignIn = s.last_ok ?? null; r.failed7d = s.failed_7d ?? 0; } }
    // the latest attempts name a customer when their key is one of ours; a stranger's stays a key
    const recent: any[] = log?.recent ?? [];
    const names = recent.length ? new Map(await Promise.all(all.map(async (c) => [await customerKey(c.email), c.email] as const))) : new Map<string, string>();

    const body: CustomerListing = {
        ok: true, total: all.length, capped: keys.length > READ_CAP, holdsPartial: holdReads > HOLD_READS, counts, matched: matched.length, page, pages, rows,
        signin: answered(log) ? { setup: log.setup, week: log.week ?? [], recent: recent.map((r) => ({ ...r, email: names.get(r.who) ?? null })) } : null,
    };
    return json(body);
}

/** The stored webhook events (bill:evt, 30 days) about these Stripe customers and subscriptions, newest first. */
async function customerEvents(customers: Set<string>, subs: Set<string>): Promise<CustomerDetail['events']> {
    if (!customers.size && !subs.size) return [];
    const mine: Key[] = [], legacy: Key[] = [];
    // ponytail: 3,000 keys (about 100 events a day for the 30 days they live); past that the newest can be
    // missed, since keys list by id. Upgrade path: a per-customer key prefix.
    for (const k of await listKeys('bill:evt:', 3000)) {
        const m = obj(k.metadata);
        if ((m?.c && customers.has(m.c)) || (m?.s && subs.has(m.s))) mine.push(k);
        else if (!m?.c && !m?.s) legacy.push(k);
    }
    // when it was applied: the key's metadata, or for an older key its expiry less the 30 days it lives
    const at = (k: Key): number | null => obj(k.metadata)?.at ?? (k.expiration ? (k.expiration - 30 * 86_400) * 1000 : null);
    const read = async (k: Key) => ({ id: k.name.slice('bill:evt:'.length), at: at(k), text: await kv().get(k.name).catch(() => null) });
    // the listing is in key order (event ids), not time: sort before keeping the newest
    const newest = (keys: Key[], n: number) => keys.sort((a, b) => (at(a) ?? 0) - (at(b) ?? 0)).slice(-n);
    const ids = [...customers, ...subs];
    const found = [
        ...await inChunks(newest(mine, 200), read),
        ...(await inChunks(newest(legacy, LEGACY_READS), read)).filter((e) => ids.some((id) => e.text?.includes(id))),
    ];
    return found.filter((e): e is CustomerDetail['events'][number] => e.text !== null).sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 100);
}

export const POST: APIRoute = async ({ request, locals }) => {
    if (!isAdminOwner(locals)) return json({ ok: false, error: 'the owner only' }, 403);
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== new URL(request.url).origin) return json({ ok: false, error: 'cross-site request refused' }, 403);
    const capped = await capRequest(request, 1024).catch(() => undefined);
    if (capped === null) return tooLarge();
    const ask = obj(await capped?.json().catch(() => null));
    if (!ask) return json({ ok: false, error: 'a JSON body is required' }, 400);
    if (!('email' in ask)) return listing(ask);
    const email = normalizeEmail(ask.email);
    if (!isEmail(email)) return json({ ok: false, error: 'an email address is required' }, 400);

    const who = await customerKey(email);
    const [entitlement, subs, account, customer, log] = await Promise.all([
        kv().get(`pro:ent:${email}`, 'json').catch(() => undefined), subsOf(email), accountOf(email), readCustomer(email).catch(() => null), py('customer', who),
    ]);
    const holds: Record<string, string> = {};
    for (const id of Object.keys(subs)) {
        const reason = holdReason(await readHold(id).catch(() => null));
        if (reason) holds[id] = reason;
    }
    const customers = new Set([customer, ...Object.values(subs).map((v) => v.customer)].filter((c): c is string => !!c));
    const body: CustomerDetail = {
        ok: true, email, who, entitlement: obj(entitlement),
        // undefined: the read failed, which is neither expired nor no row
        tier: entitlement === undefined ? 'unreadable' : activeStoredEntitlement(entitlement)?.tier ?? (entitlement ? 'expired' : null),
        subs, holds, name: account.name ?? null, providers: account.providers ?? {}, customers: [...customers],
        events: await customerEvents(customers, new Set(Object.keys(subs))).catch(() => []),
        signin: answered(log) ? { setup: log.setup, firstSeen: log.seen?.first_seen ?? null, signins: log.signins ?? [], errors: log.errors ?? [] } : null,
    };
    return json(body);
};
