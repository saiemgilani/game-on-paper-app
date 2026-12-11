// The owner's daily digest and the nightly Stripe check, both run by the Worker cron (worker.ts):
//   runStripeCheck     09:00 UTC  Game on Paper's subscriptions in Stripe against the stored entitlements. It reads
//                                 Stripe and KV and changes neither; its result is one GOP_ADMIN key the digest reads.
//   runDailyDigest     13:00 UTC  one Discord message to DISCORD_ALERT_WEBHOOK_URL (the uptime alerts' channel).
//   recordCronFailure             a failed cron task as an error_log row, which the digest lists.
// The digest names no customer: it carries Stripe ids (sub_, cus_), never an address, and error text has addresses
// taken out. Each part says "unavailable" or "not set up" when its source is missing, so nothing here needs a
// secret or a table to exist.
import { stripe, StripeError, withHolds } from './billing';
import { redactAddresses } from './pro';
import { applySubscriptions, PAID, subscriptionState, type SubscriptionState } from '../utils/billing';
import { entitlementParts } from '../utils/entitlements';
import { webhookUrl } from '../utils/feedback';
import { listEntries, OPEN_STATUSES } from '../utils/feedbackTracker';
import { inChunks, listKeys } from '../utils/kvList';
import { apiHeaders, sendToIngest } from '../utils/telemetry';

export const STRIPE_CHECK_KEY = 'ops:stripe-check';
const DAY = 86_400_000;
// ponytail: one cron run gets 1,000 subrequests. 700 entitlement rows, 20 pages of 100 subscriptions (canceled ones
// included) and 100 hold rows fit; past any of them the check says it is partial. The upgrade is a cursor kept in
// GOP_ADMIN so the next night carries on where this one stopped.
const ROW_CAP = 700;
const PAGE_CAP = 20;
const HOLD_CAP = 100;

export type Mismatch = { sub: string; customer: string | null; why: string };
export type StripeCheck = {
    at: number;
    /** why it could not run ('not set up: …' while the Stripe key is missing) */
    error?: string;
    paying: number;
    started: number;
    canceled: number;
    paidNoAccess: Mismatch[];
    accessNoPayment: Mismatch[];
    /** customers with live access no subscription pays for: granted by hand in /admin */
    handMade: number;
    /** a cap was hit or a read failed: the lists may be short */
    partial: boolean;
};

/**
 * What Stripe's subscriptions and the stored entitlements disagree on, by the rule the webhook itself applies
 * (utils/billing.ts applySubscriptions). Access that rule would grant and the row lacks is paid without access. A
 * subscription's access that rule would end, or whose subscription Stripe does not list, is access without payment.
 * `rows` holds every row read (null: none stored); an address missing from it is judged only when `allRows`.
 */
export function reconcile(states: SubscriptionState[], rows: Map<string, unknown>,
    o: { now: number; allSubs: boolean; allRows: boolean }): Pick<StripeCheck, 'paidNoAccess' | 'accessNoPayment' | 'handMade'> {
    const byEmail = new Map<string, SubscriptionState[]>();
    for (const s of states) if (s.email) byEmail.set(s.email, [...(byEmail.get(s.email) ?? []), s]);
    const listed = new Set(states.map((s) => s.id));
    const paidNoAccess: Mismatch[] = [], accessNoPayment: Mismatch[] = [];
    let handMade = 0;
    for (const email of new Set([...byEmail.keys(), ...rows.keys()])) {
        if (!rows.has(email) && !o.allRows) continue;
        const row = rows.get(email) ?? null;
        const subs = byEmail.get(email) ?? [];
        const have = entitlementParts(row, o.now);
        const merged = applySubscriptions(row, subs, o.now);
        const want = merged.changed ? entitlementParts(merged.row, o.now) : have;
        for (const part of ['pro', 'plus'] as const) {
            const h = have[part], w = want[part];
            const of = (id: string | undefined) => subs.find((s) => s.id === id);
            if (!h && w) {
                paidNoAccess.push({ sub: w.sub ?? '', customer: of(w.sub)?.customer ?? null,
                    why: `${of(w.sub)?.status ?? 'paid'} in Stripe, no live ${part === 'pro' ? want.pro!.tier : 'plus'} access` });
            } else if (h?.sub && (!w || (o.allSubs && !listed.has(h.sub)))) {
                const s = of(h.sub);
                accessNoPayment.push({ sub: h.sub, customer: s?.customer ?? null,
                    why: `${s ? `${s.status}${s.hold ? `, held (${s.hold})` : ''}` : 'not listed'} in Stripe, access to ${h.expires.slice(0, 10)}` });
            }
        }
        if ((have.pro && !have.pro.sub) || (have.plus && !have.plus.sub)) handMade++;
    }
    return { paidNoAccess, accessNoPayment, handMade };
}

/** The nightly check: the result, also stored under STRIPE_CHECK_KEY. Only GET requests go to Stripe. */
export async function runStripeCheck(env: Env, now = Date.now()): Promise<StripeCheck> {
    const session = (env as any).SESSION as KVNamespace;
    const save = async (c: StripeCheck) => {
        await ((env as any).GOP_ADMIN as KVNamespace | undefined)?.put(STRIPE_CHECK_KEY, JSON.stringify(c));
        return c;
    };
    const none: StripeCheck = { at: now, paying: 0, started: 0, canceled: 0, paidNoAccess: [], accessNoPayment: [], handMade: 0, partial: false };

    const all: any[] = [];
    let allSubs = false;
    try {
        for (let after = '', i = 0; i < PAGE_CAP && !allSubs; i++) {
            // the invoice is expanded so an unpaid renewal is not read as paid (utils/billing.ts subscriptionState)
            const page = await stripe('subscriptions', { status: 'all', limit: '100', 'expand[]': 'data.latest_invoice', ...(after ? { starting_after: after } : {}) }, 'GET');
            const data: any[] = Array.isArray(page?.data) ? page.data : [];
            all.push(...data);
            after = String(data.at(-1)?.id ?? '');
            allSubs = page?.has_more !== true || !after;
        }
    } catch (err) {
        const unset = err instanceof StripeError && err.status === 503;
        return save({ ...none, error: unset ? 'not set up: STRIPE_SECRET_KEY is not set' : String((err as Error)?.message ?? err).slice(0, 200) });
    }
    // Game on Paper's own: Checkout stamps metadata.gop_email on every subscription it makes (the account may hold others)
    const mine = all.filter((s) => typeof s?.metadata?.gop_email === 'string' && s.metadata.gop_email);
    let states = mine.map(subscriptionState);

    // holds are keyed by subscription: one listing says which of them to read
    const holdKeys = await listKeys(session, 'bill:hold:', 1000).catch(() => null);
    const held = new Set((holdKeys ?? []).map((k) => k.name.slice('bill:hold:'.length)));
    const toRead = states.filter((s) => held.has(s.id));
    const withHold = new Map((await withHolds(toRead.slice(0, HOLD_CAP))).map((s) => [s.id, s]));
    states = states.map((s) => withHold.get(s.id) ?? s);

    const keys = await listKeys(session, 'pro:ent:', ROW_CAP + 1);
    const emails = keys.slice(0, ROW_CAP).map((k) => k.name.slice('pro:ent:'.length));
    const raws = await inChunks(emails, (e) => session.get(`pro:ent:${e}`, 'json').catch(() => undefined));
    const rows = new Map<string, unknown>();
    // a row KV could not read: that address is left out of the check, not read as "no row"
    const unread = new Set<string>();
    emails.forEach((e, i) => { if (raws[i] === undefined) unread.add(e); else rows.set(e, raws[i]); });
    const allRows = keys.length <= ROW_CAP;

    const since = (now - DAY) / 1000;
    return save({
        ...none,
        paying: mine.filter((s) => PAID.has(s.status)).length,
        started: mine.filter((s) => s.created >= since).length,
        canceled: mine.filter((s) => s.canceled_at >= since).length,
        ...reconcile(states.filter((s) => !s.email || !unread.has(s.email)), rows, { now, allSubs, allRows }),
        partial: !allSubs || !allRows || unread.size > 0 || !holdKeys || holdKeys.length >= 1000 || toRead.length > HOLD_CAP,
    });
}

/** The API host's half of the digest (python/gop_routes.py _digest): a part is null when it could not be read. */
export type HostDigest = {
    signins: { ok: number; failed: number } | null;
    new_customers: number | null;
    errors: { message: string; service: string; n: number }[] | null;
    cron_failed: { message: string; n: number }[] | null;
    slow: { route: string; n: number; p95_ms: number }[] | null;
};

const NA = 'unavailable';
// our own wording with a status or an id in it: one line, addresses out
const plain = (v: unknown) => redactAddresses(String(v ?? '')).replace(/[`*~|\r\n]+/g, ' ').trim().slice(0, 160);
// an id, a route or text from the logs, in code marks so Discord formats none of it
const code = (v: unknown) => `\`${redactAddresses(String(v ?? '')).replace(/[`\r\n]+/g, ' ').trim().slice(0, 120)}\``;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const bullets = <T>(rows: T[] | null | undefined, line: (r: T) => string) => (!rows ? [`• ${NA}`] : rows.length ? rows.map((r) => `• ${line(r)}`) : ['• none']);

/** The digest as one Discord message (2,000 characters at most). Pure. */
export function digestMessage(p: { now: number; host: HostDigest | null; check: StripeCheck | null; inbox: { open: number; fresh: number } | null }): string {
    const { now, host, check, inbox } = p;
    const out = [`**Game on Paper daily digest** · 24 hours to ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC`];
    if (!host) out.push(`**Site numbers:** ${NA} (the API host did not answer)`);
    else {
        out.push(host.signins && host.new_customers !== null
            ? `**Customers:** ${host.new_customers} new · sign-ins: ${host.signins.ok} ok, ${host.signins.failed} failed`
            : `**Customers:** ${NA} (the sign-in log is not set up, or its read failed)`);
    }
    if (!check) out.push('**Subscriptions:** the Stripe check has not run yet');
    else if (check.error) out.push(`**Subscriptions:** the Stripe check could not run (${plain(check.error)})`);
    else {
        const stale = now - check.at > 1.5 * DAY ? `last ran ${new Date(check.at).toISOString().slice(0, 10)}, ` : '';
        out.push(`**Subscriptions:** ${check.paying} paying · ${check.started} started, ${check.canceled} canceled in the day to the check (${stale}${hhmm(check.at)} UTC)`
            + ` · ${check.handMade} with hand-made access${check.partial ? ' · partial: a cap was hit or a read failed' : ''}`);
        for (const [label, list] of [['Paid without access', check.paidNoAccess], ['Access without payment', check.accessNoPayment]] as const) {
            if (!list.length) { out.push(`**${label}:** none`); continue; }
            out.push(`**${label} (${list.length}):**`, ...list.slice(0, 5).map((m) => `• ${m.sub ? code(m.sub) : 'no subscription id'}${m.customer ? ` (${code(m.customer)})` : ''}: ${plain(m.why)}`));
            if (list.length > 5) out.push(`• and ${list.length - 5} more`);
        }
    }
    if (host) {
        out.push('**Top errors:**', ...bullets(host.errors, (e) => `${e.n}× ${code(e.service)}: ${code(e.message)}`));
        out.push('**Slowest routes (p95):**', ...bullets(host.slow, (s) => `${code(s.route)}: ${s.p95_ms} ms over ${s.n} requests`));
        out.push('**Failed scheduled jobs (Worker cron):**', ...bullets(host.cron_failed, (c) => `${c.n}× ${code(c.message)}`));
    }
    out.push(`**Inbox:** ${inbox ? `${inbox.open} open (${inbox.fresh} new)` : NA}`);
    const text = out.join('\n');
    return text.length > 2000 ? `${text.slice(0, 1990)}\n…` : text;
}

/** Build the digest and post it. 'unset': no webhook is configured, so nothing was posted. Throws when Discord refuses it. */
export async function runDailyDigest(env: Env, now = Date.now()): Promise<'sent' | 'unset'> {
    const e = env as any;
    const admin = e.GOP_ADMIN as KVNamespace | undefined;
    const hook = webhookUrl(e.DISCORD_ALERT_WEBHOOK_URL);
    if (!hook) { console.info('daily digest: DISCORD_ALERT_WEBHOOK_URL is not set, so nothing was posted'); return 'unset'; }
    const [host, check, inbox] = await Promise.all([
        !e.PYTHON_HTTP_URL ? null : fetch(`${e.PYTHON_HTTP_URL}/gop/admin/digest`, {
            headers: { 'X-GOP-Key': e.GOP_INGEST_KEY ?? '', ...apiHeaders(e.GOP_ORIGIN_KEY) }, signal: AbortSignal.timeout(15_000),
        }).then((r) => (r.ok ? r.json() as Promise<HostDigest> : null)).catch(() => null),
        !admin ? null : admin.get<StripeCheck>(STRIPE_CHECK_KEY, 'json').catch(() => null),
        !admin ? null : listEntries(admin).then((all) => ({
            open: all.filter((x) => OPEN_STATUSES.includes(x.status)).length, fresh: all.filter((x) => x.status === 'new').length,
        })).catch(() => null),
    ]);
    const res = await fetch(hook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: digestMessage({ now, host, check, inbox }), allowed_mentions: { parse: [] } }),
        signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`the Discord post failed (HTTP ${res.status})`);
    return 'sent';
}

/** A cron task's failure as an error_log row (service 'cron'), so the digest can list it. Never throws. */
export async function recordCronFailure(env: Env, task: string, err: unknown): Promise<void> {
    const e = env as any;
    if (!e.PYTHON_HTTP_URL || e.TELEMETRY_ENABLED === '0') return;
    await sendToIngest([{ table: 'error_log', row: {
        service: 'cron', level: 'error', message: redactAddresses(`${task}: ${err}`).slice(0, 500), stack: null, path: null, game_id: null, context: null,
    } }], { url: `${e.PYTHON_HTTP_URL}/gop/ingest`, key: e.GOP_INGEST_KEY ?? '', origin: e.GOP_ORIGIN_KEY }).catch(() => {});
}
