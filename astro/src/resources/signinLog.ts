// The customer sign-in log: one row per attempt in gop.signin_log (python/sql/2026-12-11_signin_log.sql), read by
// /admin's Customers tab. A row names the customer by address and the visitor by a coarse network, never by IP.
// Fail-open like the rest of telemetry: nothing here may fail or slow a sign-in. Deleting the account erases the
// address's rows and an email change moves them (forgetSignIns); rows older than 13 months are pruned nightly
// (sdv-db infra/postgresql/gop_prune.sql).
//
//   step     method   ok     reason when not ok
//   request  email    link mailed   human-check | bad-address | no-entitlement | cooldown | send-failed | error
//   signin   email    signed in     bad-link | not-configured
//   signin   google   signed in     denied | state | exchange | token | unverified | no-entitlement | not-configured
// A request the rate limit refused gets no row (request_log has its 429). The log is still not flood-proof:
// /pro/auth has no rate limit, so each bad link adds a row, as it already adds one to request_log.
import { env, waitUntil } from 'cloudflare:workers';
import { getSecret } from 'astro:env/server';
import { listKeys } from '../utils/kvList';
import { isEmail, normalizeEmail } from '../utils/pro';
import { apiHeaders, clientIp, coarseIp, gopStorage, sendToIngest, type GopEvent } from '../utils/telemetry';

export type SignInAttempt = {
    /** the address, once there is a valid one; a failure before that has none */
    email?: string | null; step: 'request' | 'signin'; method: 'email' | 'google'; ok: boolean; reason?: string
};

export async function signInEvents(headers: Headers, a: SignInAttempt): Promise<GopEvent[]> {
    const who = a.email && isEmail(normalizeEmail(a.email)) ? normalizeEmail(a.email) : null;
    const events: GopEvent[] = [{ table: 'signin_log', row: {
        who, step: a.step, method: a.method, ok: a.ok, reason: a.ok ? null : (a.reason ?? '').slice(0, 40) || null,
        ip_net: coarseIp(clientIp(headers)),
    } }];
    // a customer from before the log existed gets their first-seen date here; later sign-ins change nothing
    if (who && a.ok && a.step === 'signin') events.push({ table: 'customer_seen', row: { who, source: 'signin' } });
    return events;
}

/**
 * Log one attempt. By default the row rides the request's telemetry batch (middleware emit). `after`: the caller
 * runs after the response (waitUntil), when that batch has gone, so the row is posted on its own.
 */
export async function logSignIn(headers: Headers, a: SignInAttempt, after = false): Promise<void> {
    try {
        const events = await signInEvents(headers, a);
        if (!after) { gopStorage.getStore()?.events.push(...events); return; }
        if (getSecret('TELEMETRY_ENABLED') === '0') return;  // the switch the request's own batch obeys (middleware)
        // sendToIngest posts nothing without the key
        await sendToIngest(events, { url: `${getSecret('PYTHON_HTTP_URL') || 'http://python:5000'}/gop/ingest`, key: getSecret('GOP_INGEST_KEY') ?? '', origin: getSecret('GOP_ORIGIN_KEY') });
    } catch { /* fail-open */ }
}

type Forget = { who: string; to: string | null; until: string };
export const FORGET_PREFIX = 'ops:forget:';
const FORGET_TTL_S = 30 * 86_400;
// the nightly run leaves a request this young alone: the API host may still hold its rows in its write buffer, and a
// fresh key may not be listed yet (KV lists are eventually consistent), which could reorder a move and an erase
const FORGET_SETTLE_MS = 15 * 60_000;
let lastKeyMs = 0;
const store = (): KVNamespace | undefined => (env as { GOP_ADMIN?: KVNamespace }).GOP_ADMIN;

/** 'done' when the API host took it; 'drop' on 400 (a request that can never succeed); 'keep' otherwise. */
async function postForget(job: Forget): Promise<'done' | 'drop' | 'keep'> {
    try {
        const r = await fetch(`${getSecret('PYTHON_HTTP_URL') || 'http://python:5000'}/gop/forget`, {
            method: 'POST', body: JSON.stringify(job), signal: AbortSignal.timeout(5_000),
            headers: { 'Content-Type': 'application/json', 'X-GOP-Key': getSecret('GOP_INGEST_KEY') ?? '', ...apiHeaders(getSecret('GOP_ORIGIN_KEY')) },
        });
        return r.ok ? 'done' : r.status === 400 ? 'drop' : 'keep';
    } catch { return 'keep'; }
}

/**
 * Erase an address's sign-in rows (account deletion), or move them to `to` (email change). Never throws. The request
 * is also kept in GOP_ADMIN and repeated at 04:00 UTC (retryForgets): that finishes one the API host did not take, and
 * catches a row it still held in its write buffer. The kept request holds the address for at most 30 days: one the
 * API host refuses for 30 nights is dropped. Only the KV write is awaited: the call to the API host runs after the
 * response (waitUntil), so a slow host never slows a deletion or an email change.
 */
export async function forgetSignIns(email: string, to?: string): Promise<void> {
    const job: Forget = { who: normalizeEmail(email), to: to ? normalizeEmail(to) : null, until: new Date().toISOString() };
    // keyed by time (KV lists keys by name), so the nightly run repeats requests in the order they were made; never
    // the same millisecond twice in an isolate, and the address rides in the metadata, not the key name the KV
    // browser shows. shortcut: metadata is capped at 1,024 bytes, which two long non-ASCII addresses can pass; the
    // put then fails and only the call below runs
    lastKeyMs = Math.max(Date.now(), lastKeyMs + 1);
    try { await store()?.put(`${FORGET_PREFIX}${lastKeyMs}:${crypto.randomUUID()}`, '', { metadata: job, expirationTtl: FORGET_TTL_S }); } catch { /* the call below still runs */ }
    const sent = postForget(job);
    // no request context to wait on (a test's module mock): wait here instead
    try { waitUntil(sent); } catch { await sent; }
}

/**
 * The nightly repeat, oldest first, of requests at least 15 minutes old: each the API host takes is done and removed,
 * one it answers 400 is dropped. It stops at the first it cannot take (down, or not deployed yet), so a move is never
 * overtaken by a later erase of the address it moved to. Returns how many were done.
 */
export async function retryForgets(): Promise<number> {
    const kv = store();
    if (!kv) return 0;
    let done = 0;
    // shortcut: 200 kept requests a night (a call and a delete each, about 400 of the cron run's 1,000 subrequests,
    // beside the marker sweep); the rest wait a night. Deletions are a handful a day: raise it if they pile up
    for (const k of await listKeys(kv, FORGET_PREFIX, 200)) {
        const job = k.metadata as Forget | undefined;
        if (!job?.who) { await kv.delete(k.name); continue; }
        if (!(Number(k.name.slice(FORGET_PREFIX.length).split(':', 1)[0]) <= Date.now() - FORGET_SETTLE_MS)) break;
        const got = await postForget(job);
        if (got === 'keep') break;
        await kv.delete(k.name);
        if (got === 'done') done++;
    }
    return done;
}
