// The nightly account clean-up: an account goes ACCOUNT_KEEP_MONTHS after its plan ends (the privacy policy's "How long
// we keep it"). Off until ACCOUNT_CLEANUP is set (worker.ts); "count" reads (Stripe too) and logs, and writes nothing.
//
// It never cancels a subscription and never mails anyone. Anything uncertain keeps the account: a row that can't be read,
// a Stripe answer that can't be, an open checkout, a subscription Stripe still has, an email change part-way through.

import { EntitlementBusy, withEntitlementWrites, type EntitlementWrites } from './entitlementWrites';
import { env } from 'cloudflare:workers';
import { cleanupMode, noPlanSince, pastKeep, planEnd } from '../utils/accountCleanup';
import { ALERTS_PREFIX } from '../utils/followAlerts';
import { getMany, inChunks, listKeys } from '../utils/kvList';
import { isEmail } from '../utils/pro';
import { StripeError } from './billing';
import { liveSubscriptions, lockChange, removeAddress, startDeletion, unlockChange } from './account';

/** Every family of rows a deletion removes (ROWS in resources/account.ts): an address is found by any one of them. */
const FAMILIES = ['pro:ent:', 'pro:cust:', 'bill:subs:', 'pro:acct:', 'pro:board:', 'pro:board-mbb:', 'pro:filters:', 'pro:noplan:', 'plus:teams:',
    'plus:players:', ALERTS_PREFIX];
/** The families keyed <email>:<league>. */
const BY_LEAGUE = new Set(['plus:teams:', 'plus:players:']);
// One night's work, inside the cron minute's 1,000 operations: about 50 to list, 200 to read, 200 marks, and some 30 to
// an account deleted.
// ponytail: past MAX_ADDRESSES the rest wait and the log line says "partial"; page through by day if that is ever reached
export const MAX_ADDRESSES = 5_000;
export const MAX_MARKS = 200;
export const MAX_DELETIONS = 10;

export interface CleanupRun {
    addresses: number
    due: number          // past their keep, by the stored rows
    deleted: number      // in "count" mode: would have been, of the night's MAX_DELETIONS
    kept: number         // due, but a fresh look (or Stripe, or an open checkout) says not yet
    unreadable: number   // a row that couldn't be read, so nothing was decided
    marked: number       // seen without a plan for the first time: their time starts now
    markFailed: number   // marks that couldn't be written or cleared: tried again tomorrow
    count: boolean       // "count" mode: nothing was written
    partial: boolean     // more addresses than one run reads
    error?: string
}

/** Every address with a row, and whether there were more than one run reads. */
async function addresses(kv: KVNamespace): Promise<{ emails: string[]; partial: boolean }> {
    const lists = await Promise.all(FAMILIES.map((prefix) => listKeys(kv, prefix, MAX_ADDRESSES + 1)));
    const all = new Set(lists.flatMap((keys, i) => keys.map(({ name }) => {
        const rest = name.slice(FAMILIES[i].length);
        return BY_LEAGUE.has(FAMILIES[i]) ? rest.slice(0, Math.max(0, rest.lastIndexOf(':'))) : rest;   // <email>:<league>
    })).filter(isEmail));
    const emails = [...all].sort();
    return { emails: emails.slice(0, MAX_ADDRESSES), partial: emails.length > MAX_ADDRESSES || lists.some((l) => l.length > MAX_ADDRESSES) };
}

/** When each address's plan ended, from one read of its rows: a time, 'live', 'unmarked' (no plan on record, no mark yet)
 * or 'unreadable'. */
type Since = number | 'live' | 'unmarked' | 'unreadable';
type RetentionState = { since: Since; marked: boolean; ended: boolean };
async function sinceOf(kv: KVNamespace, emails: string[], now: number, writes?: EntitlementWrites): Promise<Map<string, RetentionState>> {
    const families = ['pro:ent:', 'bill:subs:', 'pro:noplan:', 'pro:acct:'];
    const rows = await getMany(kv, emails.flatMap((e) => families.map((f) => f + e)));
    return new Map(emails.map((e): [string, RetentionState] => {
        const keys = families.map((f) => f + e);
        if (!keys.every((k) => rows.has(k))) return [e, { since: 'unreadable', marked: false, ended: false }];
        const [ent, views, mark, acct] = keys.map((k) => rows.get(k));
        if (writes && JSON.stringify(ent) !== JSON.stringify(writes.read(e))) return [e, { since: 'unreadable', marked: false, ended: false }];
        const end = planEnd(ent, views, now);
        const since: Since = end.state === 'ended' ? end.at : end.state !== 'none' ? end.state
            : mark == null ? 'unmarked' : noPlanSince(mark, acct) ?? 'unreadable';
        return [e, { since, marked: mark != null, ended: end.state === 'ended' }];
    }));
}

/** Read fresh: when the plan of an address found due ended, or null to keep it (see above). Reads only. */
async function stillDue(kv: KVNamespace, email: string, now: number, writes?: EntitlementWrites): Promise<number | null> {
    const current = (await sinceOf(kv, [email], now, writes)).get(email);
    const since = current?.since;
    if (typeof since !== 'number' || !pastKeep(since, now)) return null;
    // ask Stripe about every subscription the rows name too, whoever it names now: past its end, a plan row's own is not
    // among those liveSubscriptions looks up itself
    const [ent, views] = await Promise.all([`pro:ent:${email}`, `bill:subs:${email}`].map((k) => kv.get<Record<string, unknown>>(k, 'json')));
    if (writes && JSON.stringify(ent) !== JSON.stringify(writes.read(email))) return null;
    // A renewal or a newly recorded end may have landed since the bulk read.
    // The direct reads used to identify subscriptions must agree on eligibility too.
    const latest = planEnd(ent, views, now);
    if (current?.ended ? latest.state !== 'ended' || latest.at !== since : latest.state !== 'none') return null;
    const named = [ent?.sub, ent?.plusSub, ...Object.keys(views ?? {})].filter((s): s is string => typeof s === 'string');
    if ((await liveSubscriptions(email, ent, { cleared: named, anyOwner: true })).length) return null;
    // the last look before the removal: a checkout started in the last two days
    return await kv.get(`bill:open:${email}`) === null ? since : null;
}

/** Delete one address found due. False: it is kept. Throws when Stripe or storage fails. */
async function cleanOne(kv: KVNamespace, email: string, now: number): Promise<boolean> {
    return withEntitlementWrites([email], writes => cleanGuarded(kv, email, now, writes));
}

async function cleanGuarded(kv: KVNamespace, email: string, now: number, writes: EntitlementWrites): Promise<boolean> {
    // the lock names a live deletion token, so no email change or deletion starts on this address meanwhile
    const token = await startDeletion(email);
    try {
        if ((await lockChange(email, token)) === 'busy') return false;
        try {
            const since = await stillDue(kv, email, now, writes);
            if (since === null) return false;
            // the first write and the last delete: if anything between them fails (a row, the cookies' refusal, the
            // deletion's own mark), this row brings the address back tomorrow, still due, and all of it is done again
            const mark = `pro:noplan:${email}`;
            await writes.checkpoint();
            await kv.put(mark, JSON.stringify(new Date(since).toISOString()));
            await removeAddress(email, token, writes, mark);
            await kv.delete(mark);
            return true;
        } finally {
            await unlockChange(email, token);
        }
    } finally {
        await kv.delete(`pro:del:${token}`).catch(() => {});   // its 15 minutes end it anyway
    }
}

/** The night's run; null while the switch is off. */
export async function runAccountCleanup(setting: unknown, now = Date.now()): Promise<CleanupRun | null> {
    const mode = cleanupMode(setting);
    if (mode === 'off') return null;
    const kv: KVNamespace = env.SESSION;
    const { emails, partial } = await addresses(kv);
    const found = [...await sinceOf(kv, emails, now)];
    const due = found.filter(([, { since }]) => typeof since === 'number' && pastKeep(since, now)).map(([e]) => e);
    const run: CleanupRun = {
        addresses: emails.length, due: due.length, deleted: 0, kept: 0, marked: 0, markFailed: 0, partial, count: mode === 'count',
        unreadable: found.filter(([, { since }]) => since === 'unreadable').length,
    };
    if (mode === 'delete') await writeMarks(kv, found, run, now);

    // each night starts further along, so ten that stay kept can't hold up the rest
    const from = due.length ? (Math.floor(now / 86_400_000) * MAX_DELETIONS) % due.length : 0;
    for (const email of [...due.slice(from), ...due.slice(0, from)].slice(0, MAX_DELETIONS)) {
        try {
            const gone = run.count ? await stillDue(kv, email, now) !== null : await cleanOne(kv, email, now);
            if (gone) run.deleted++; else run.kept++;
        } catch (err) {
            if (err instanceof EntitlementBusy) { run.kept++; continue; }
            // Stripe or storage is down: the rest wait for tomorrow. No address in the log.
            run.error = err instanceof StripeError ? `Stripe ${err.status}` : (err as Error)?.name ?? 'error';
            break;
        }
    }
    return run;
}

/** Start the time of an address first seen without a plan, and clear the mark of one whose plan came back. */
async function writeMarks(kv: KVNamespace, found: [string, { since: Since; marked: boolean }][], run: CleanupRun, now: number): Promise<void> {
    // a plan came back: its old mark must not count against it when that plan ends without a record
    const stale = found.filter(([, { since, marked }]) => marked && since === 'live').map(([e]) => e);
    const unmarked = found.filter(([, { since }]) => since === 'unmarked').map(([e]) => e);
    const marks = [...stale.map((e) => () => kv.delete(`pro:noplan:${e}`)),
        ...unmarked.map((e) => async () => { await kv.put(`pro:noplan:${e}`, JSON.stringify(new Date(now).toISOString())); run.marked++; })];
    await inChunks(marks.slice(0, MAX_MARKS), (write) => write().catch(() => { run.markFailed++; }));
}

/** The run's log line: counts only. */
export const cleanupLog = (r: CleanupRun): string => `account clean-up: ${r.addresses} addresses${r.partial ? ' (partial)' : ''}, ${r.due} due, `
    + `${r.deleted} ${r.count ? 'would be deleted tonight' : 'deleted'}, ${r.kept} kept, ${r.unreadable} unreadable, `
    + (r.count ? 'nothing written' : `${r.marked} first seen without a plan`)
    + (r.markFailed ? `, ${r.markFailed} marks not written` : '')
    + (r.error ? `; stopped early (${r.error})` : '');
