// The customer sign-in log: one row per attempt in gop.signin_log (python/sql/2026-12-11_signin_log.sql), read by
// /admin's Customers tab. A row names the customer by customerKey (a hash) and the visitor by a coarse network,
// never by address or IP. Fail-open like the rest of telemetry: nothing here may fail or slow a sign-in.
//
//   step     method   ok     reason when not ok
//   request  email    link mailed   human-check | bad-address | no-entitlement | cooldown | send-failed | error
//   signin   email    signed in     bad-link | not-configured
//   signin   google   signed in     denied | state | exchange | token | unverified | no-entitlement | not-configured
// A request the rate limit refused gets no row (request_log has its 429). The log is still not flood-proof:
// /pro/auth has no rate limit, so each bad link adds a row, as it already adds one to request_log. The key is a pseudonym, not a secret: someone who can read the table and knows an address
// can check it. It keeps addresses out of Postgres, which the Worker can only append to.
import { getSecret } from 'astro:env/server';
import { customerKey, isEmail } from '../utils/pro';
import { clientIp, coarseIp, gopStorage, sendToIngest, type GopEvent } from '../utils/telemetry';

export type SignInAttempt = {
    /** the address, once there is a valid one; a failure before that has none */
    email?: string | null; step: 'request' | 'signin'; method: 'email' | 'google'; ok: boolean; reason?: string
};

export async function signInEvents(headers: Headers, a: SignInAttempt): Promise<GopEvent[]> {
    const who = a.email && isEmail(a.email) ? await customerKey(a.email) : null;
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
