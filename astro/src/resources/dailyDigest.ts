// The owner's daily digest and the nightly Stripe check, both run by the Worker cron (worker.ts):
//   runStripeCheck     09:00 UTC  Game on Paper's subscriptions in Stripe against the stored entitlements. It reads
//                                 Stripe and KV and changes neither; its result is one GOP_ADMIN key the digest reads.
//   runDailyDigest     13:00 UTC  one Discord message to DISCORD_ALERT_WEBHOOK_URL (the uptime alerts' channel).
//   recordCronFailure             a failed cron task as an error_log row, which the digest lists.
// The digest names no customer: it carries subscription ids (sub_), never an address or a customer id, and text from
// the logs goes through the Sentry scrubber first (addresses, IP addresses, tokens). Each part says "unavailable" or
// "not set up" when its source is missing, so nothing here needs a secret or a table to exist.
import { readHold, stripe, StripeError, withHolds } from './billing';
import { redactAddresses } from './pro';
import { applySubscriptions, PAID, subscriptionState, type SubscriptionState } from '../utils/billing';
import { entitlementParts } from '../utils/entitlements';
import { webhookUrl } from '../utils/feedback';
import { OPEN_STATUSES, THREAD_ID, type FeedbackStatus } from '../utils/feedbackTracker';
import { getMany, listKeys } from '../utils/kvList';
import { FILTERED, scrubString } from '../utils/sentryScrub';
import { apiHeaders, sendToIngest } from '../utils/telemetry';

export const STRIPE_CHECK_KEY = 'ops:stripe-check';
const DAY = 86_400_000;
// ponytail: one cron run gets 1,000 operations and shares them with that minute's other tasks. At the caps this
// uses about 130: 20 pages of 100 subscriptions (canceled ones included), the hold listing, 100 hold rows, and 700
// entitlement rows read 100 to an operation. Past a cap the check says it is partial. The upgrade is a cursor kept
// in GOP_ADMIN so the next night carries on where this one stopped.
const ROW_CAP = 700;
const PAGE_CAP = 20;
const HOLD_CAP = 100;

type Mismatch = { sub: string; customer: string | null; why: string };
export type StripeCheck = {
    at: number;
    /** why it could not run ('not set up: …' while the Stripe key is missing) */
    error?: string;
    paying: number;
    started: number;
    canceled: number;
    paidNoAccess: Mismatch[];
    accessNoPayment: Mismatch[];
    /** access is there and paid for, but the webhook's merge would still change the row: a missed upgrade or
     *  renewal, or a part still named for a subscription that ended (absent from a result stored before this field) */
    outOfStep?: Mismatch[];
    /** customers with live access no subscription pays for: granted by hand in /admin */
    handMade: number;
    /** a cap was hit or a read failed: the lists may be short */
    partial: boolean;
};

/**
 * What Stripe's subscriptions and the stored entitlements disagree on, by the rule the webhook itself applies
 * (utils/billing.ts applySubscriptions). Access that rule would grant and the row lacks is paid without access. A
 * subscription's access that rule would end, or whose subscription Stripe does not list, is access without payment.
 * Any other change the rule would make to a row (its tier, its end, the subscription it names) is out of step.
 * `rows` holds every row read (null: none stored); an address missing from it is judged only when `allRows`.
 */
export function reconcile(states: SubscriptionState[], rows: Map<string, unknown>,
    o: { now: number; allSubs: boolean; allRows: boolean }): Required<Pick<StripeCheck, 'paidNoAccess' | 'accessNoPayment' | 'outOfStep' | 'handMade'>> {
    const byEmail = new Map<string, SubscriptionState[]>();
    for (const s of states) if (s.email) byEmail.set(s.email, [...(byEmail.get(s.email) ?? []), s]);
    const listed = new Set(states.map((s) => s.id));
    const paidNoAccess: Mismatch[] = [], accessNoPayment: Mismatch[] = [], outOfStep: Mismatch[] = [];
    const say = (p: ReturnType<typeof entitlementParts>) => [p.pro && `${p.pro.tier} to ${p.pro.expires.slice(0, 10)}`,
        p.plus && `plus to ${p.plus.expires.slice(0, 10)}`].filter(Boolean).join(' and ') || 'no live access';
    let handMade = 0;
    for (const email of new Set([...byEmail.keys(), ...rows.keys()])) {
        if (!rows.has(email) && !o.allRows) continue;
        const row = rows.get(email) ?? null;
        const subs = byEmail.get(email) ?? [];
        const have = entitlementParts(row, o.now);
        const merged = applySubscriptions(row, subs, o.now);
        const want = merged.changed ? entitlementParts(merged.row, o.now) : have;
        const before = paidNoAccess.length + accessNoPayment.length;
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
        if (merged.changed && paidNoAccess.length + accessNoPayment.length === before) {
            const part = (['pro', 'plus'] as const).find((p) => JSON.stringify(have[p]) !== JSON.stringify(want[p]));
            const s = subs.find((x) => x.id === (part && (want[part]?.sub ?? have[part]?.sub))) ?? subs[0];
            outOfStep.push({ sub: s?.id ?? '', customer: s?.customer ?? null, why: `the row has ${say(have)}; Stripe: ${merged.detail}` });
        }
        if ((have.pro && !have.pro.sub) || (have.plus && !have.plus.sub)) handMade++;
    }
    return { paidNoAccess, accessNoPayment, outOfStep, handMade };
}

const blank = (at: number): StripeCheck => ({ at, paying: 0, started: 0, canceled: 0, paidNoAccess: [], accessNoPayment: [], outOfStep: [], handMade: 0, partial: false });

/** The nightly check: the result, also stored under STRIPE_CHECK_KEY. Only GET requests go to Stripe. */
export async function runStripeCheck(env: Env, now = Date.now()): Promise<StripeCheck> {
    const session = (env as any).SESSION as KVNamespace;
    const save = async (c: StripeCheck) => {
        await ((env as any).GOP_ADMIN as KVNamespace | undefined)?.put(STRIPE_CHECK_KEY, JSON.stringify(c));
        return c;
    };
    const none = blank(now);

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
        // billing.ts stripe() answers 503 for a missing key; a 503 from Stripe itself is an outage, not "not set up"
        const unset = err instanceof StripeError && err.status === 503 && /unset/.test(err.message);
        return save({ ...none, error: unset ? 'not set up: STRIPE_SECRET_KEY is not set' : logText((err as Error)?.message ?? err, 200) });
    }
    // Game on Paper's own: Checkout stamps metadata.gop_email on every subscription it makes (the account may hold others)
    const mine = all.filter((s) => typeof s?.metadata?.gop_email === 'string' && s.metadata.gop_email);
    let states = mine.map(subscriptionState);

    // An address whose hold or row could not be read is left out of the check: a held subscription read as paid, or a
    // row read as missing, would be a false alarm. A KV failure makes the result partial; it never stops the check.
    const unread = new Set<string>();
    // holds are keyed by subscription: one listing says which of them to read
    const holdKeys = await listKeys(session, 'bill:hold:', 1000).catch(() => null);
    const held = new Set((holdKeys ?? []).map((k) => k.name.slice('bill:hold:'.length)));
    const toRead = states.filter((s) => held.has(s.id));
    const withHold = new Map((await withHolds(toRead.slice(0, HOLD_CAP), readHold).catch(() => [])).map((s) => [s.id, s]));
    for (const s of toRead) if (!withHold.has(s.id) && s.email) unread.add(s.email);
    states = states.map((s) => withHold.get(s.id) ?? s);

    const keys = await listKeys(session, 'pro:ent:', ROW_CAP + 1).catch(() => null);
    const emails = (keys ?? []).slice(0, ROW_CAP).map((k) => k.name.slice('pro:ent:'.length));
    const read = await getMany(session, emails.map((e) => `pro:ent:${e}`));
    const rows = new Map<string, unknown>();
    for (const e of emails) {
        if (read.has(`pro:ent:${e}`) && !unread.has(e)) rows.set(e, read.get(`pro:ent:${e}`));
        else unread.add(e);
    }
    const allRows = keys !== null && keys.length <= ROW_CAP;
    // without the list of holds (it failed, or filled its page) a refunded customer would read as paid for: judge nobody
    const holdsKnown = holdKeys !== null && holdKeys.length < 1000;
    if (!holdsKnown) { states = []; rows.clear(); }

    const since = (now - DAY) / 1000;
    return save({
        ...none,
        paying: mine.filter((s) => PAID.has(s.status)).length,
        started: mine.filter((s) => s.created >= since).length,
        canceled: mine.filter((s) => s.canceled_at >= since).length,
        ...reconcile(states.filter((s) => !s.email || !unread.has(s.email)), rows, { now, allSubs, allRows }),
        partial: !allSubs || !allRows || unread.size > 0 || !holdsKnown,
    });
}

/** The API host's half of the digest (python/gop_routes.py _digest): a part is null when it could not be read. */
export type HostDigest = {
    signins: { ok: number; failed: number } | null;
    /** first-seen rows of the day: by a first entitlement row, and by a first sign-in the log saw */
    new_customers: number | null;
    first_signins: number | null;
    errors: { message: string; service: string; n: number }[] | null;
    cron_failed: { message: string; n: number }[] | null;
    slow: { route: string; n: number; p95_ms: number }[] | null;
};

const NA = 'unavailable';
// with a `::` in it, or four or more groups
const IPV6 = /\b(?:[0-9a-f]{1,4}:){1,7}:[0-9a-f:]*|(?<![\w:])::[0-9a-f][0-9a-f:]*|\b[0-9a-f]{1,4}(?::[0-9a-f]{1,4}){3,7}\b/gi;
const QUERY = /\?[^\s"'<>]+/g;
/**
 * Text from a log or an upstream error, fit to post or store, on one line: the Sentry scrubber's rules (secrets,
 * tokens, addresses, IPv4), then every query string whole, IPv6, and anything else shaped like an address. A
 * browser's error message is text a visitor sent. The cut comes after the scrub and counts code points, so it leaves
 * neither half an address nor half an emoji.
 */
export const logText = (v: unknown, max = 120) => Array.from(
    redactAddresses(scrubString(String(v ?? '')).replace(QUERY, `?${FILTERED}`).replace(IPV6, FILTERED)).replace(/[`\r\n]+/g, ' ').trim(),
).slice(0, max).join('');
// our own wording with a status in it
const plain = (v: unknown) => redactAddresses(String(v ?? '')).replace(/[`*~|\r\n]+/g, ' ').trim().slice(0, 160);
// an id, a route or text from the logs, in code marks so Discord formats none of it
const code = (v: unknown) => `\`${logText(v)}\``;
const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const bullets = <T>(rows: T[] | null | undefined, line: (r: T) => string) => (!rows ? [`• ${NA}`] : rows.length ? rows.map((r) => `• ${line(r)}`) : ['• none']);

/** The digest as one Discord message (2,000 characters at most). Pure. The one-line parts come first, so a long day
 *  loses rows of a list, not a count. */
export function digestMessage(p: { now: number; host: HostDigest | null; check: StripeCheck | null; inbox: { open: number; fresh: number } | null }): string {
    const { now, host, check, inbox } = p;
    const out = [`**Game on Paper daily digest** · 24 hours to ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC`];
    if (!host) out.push(`**Site numbers:** ${NA} (the API host did not answer)`);
    else {
        out.push(host.signins && host.new_customers !== null
            ? `**Customers:** ${host.new_customers} new · ${host.first_signins ?? 0} first seen at sign-in · sign-ins: ${host.signins.ok} ok, ${host.signins.failed} failed attempts`
            : `**Customers:** ${NA} (the sign-in log is not set up, or its read failed)`);
    }
    // the check runs four hours before the digest: one older than half a day is a night that was missed
    const ran = check && !check.error;
    const stale = check && now - check.at > DAY / 2 ? `last ran ${new Date(check.at).toISOString().slice(0, 10)}, ` : '';
    if (!check) out.push('**Subscriptions:** the Stripe check has not run yet');
    else if (check.error) out.push(`**Subscriptions:** no Stripe check result (${stale}${plain(check.error)})`);
    else {
        out.push(`**Subscriptions:** ${check.paying} active or trialing · ${check.started} started, ${check.canceled} canceled or set to cancel in the day to the check (${stale}${hhmm(check.at)} UTC)`
            + ` · ${check.handMade} with hand-made access${check.partial ? ' · partial: a cap was hit or a read failed' : ''}`);
    }
    out.push(`**Inbox:** ${inbox ? `${inbox.open} open (${inbox.fresh} new)` : NA}`);
    for (const [label, list] of ran ? [['Paid without access', check.paidNoAccess], ['Access without payment', check.accessNoPayment],
        ['Row out of step with Stripe', check.outOfStep ?? []]] as const : []) {
        if (!list.length) { out.push(`**${label}:** ${check?.partial ? 'none in what was read' : 'none'}`); continue; }
        out.push(`**${label} (${list.length}):**`, ...list.slice(0, 5).map((m) => `• ${m.sub ? code(m.sub) : 'no subscription id'}: ${plain(m.why)}`));
        if (list.length > 5) out.push(`• and ${list.length - 5} more`);
    }
    if (host) {
        out.push('**Failed scheduled jobs (Worker cron):**', ...bullets(host.cron_failed, (c) => `${c.n}× ${code(c.message)}`));
        out.push('**Top errors:**', ...bullets(host.errors, (e) => `${e.n}× ${code(e.service)}: ${code(e.message)}`));
        out.push('**Slowest routes (p95):**', ...bullets(host.slow, (s) => `${code(s.route)}: ${s.p95_ms} ms over ${s.n} requests`));
    }
    // Discord takes 2,000 characters. Whole lines are kept while they fit, so a cut never leaves a code mark open.
    const kept: string[] = [];
    let size = 0;
    for (const line of out) {
        if (size + line.length + 1 > 1950) { kept.push(`… ${out.length - kept.length} more lines did not fit`); break; }
        kept.push(line);
        size += line.length + 1;
    }
    return kept.join('\n');
}

/** Open and new items in the feedback inbox (utils/feedbackTracker.ts), read 100 to an operation. null: a read failed. */
async function inboxCounts(admin: KVNamespace): Promise<{ open: number; fresh: number } | null> {
    const keys = await listKeys(admin, 'feedback:', 1001);
    if (keys.length > 1000) return null;  // shortcut: past 1,000 keys the count reads "unavailable"; page the list then
    const names = keys.map((k) => k.name).filter((n) => THREAD_ID.test(n.slice('feedback:'.length)));
    const read = await getMany(admin, names);
    if (read.size < names.length) return null;
    const status = [...read.values()].map((e) => (e as { status?: FeedbackStatus } | null)?.status);
    return { open: status.filter((s) => s && OPEN_STATUSES.includes(s)).length, fresh: status.filter((s) => s === 'new').length };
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
        // null is "never ran"; a read that failed says so
        !admin ? null : admin.get<StripeCheck>(STRIPE_CHECK_KEY, 'json').catch(() => ({ ...blank(now), error: 'the stored result could not be read' })),
        !admin ? null : inboxCounts(admin).catch(() => null),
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
        service: 'cron', level: 'error', message: logText(`${task}: ${err}`, 500), stack: null, path: null, game_id: null, context: null,
    } }], { url: `${e.PYTHON_HTTP_URL}/gop/ingest`, key: e.GOP_INGEST_KEY ?? '', origin: e.GOP_ORIGIN_KEY }).catch(() => {});
}
