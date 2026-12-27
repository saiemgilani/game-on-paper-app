import { env } from 'cloudflare:workers';
import type { EntitlementRow } from '../utils/entitlements';

// KV is the entitlement store. An R2 object contains only a random generation, a
// deadline and a checksum of the last row (including absence). Keep the latest
// receipt outside auth/ so a delayed sweep cannot unlock a newer writer.
const LEASE_MS = 5 * 60_000;
export class EntitlementBusy extends Error {
    constructor() { super('Account update in progress. Retry shortly.'); }
}

export async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const RECEIPT_PREFIX = 'entwrite/';

interface Receipt { until: number; digest: string; pending?: string }
interface Claim extends Receipt { key: string; etag: string; email: string; current: unknown }

export interface EntitlementWrites {
    checkpoint(): Promise<void>;
    read(email: string): unknown;
    store(email: string, next: EntitlementRow | null): Promise<void>;
}

// Only an explicit throttle proves the write was refused. A transport
// timeout must never clear an outstanding intent or trigger a blind retry.
function throttled(err: unknown): boolean {
    return (err as { status?: number } | null)?.status === 429
        || (err instanceof Error && /\b429\b/.test(err.message));
}

async function replace(bucket: R2Bucket, claim: Claim, until: number, digest: string, pending?: string) {
    const body = JSON.stringify({ until, digest, pending, nonce: crypto.randomUUID() });
    const put = () => bucket.put(claim.key, body, {
        onlyIf: claim.etag ? { etagMatches: claim.etag } : { etagDoesNotMatch: '*' },
    });
    const result = await put().catch(async err => {
        if (!throttled(err)) throw err;
        await new Promise(resolve => setTimeout(resolve, 1_100));
        return put(); // same precondition, even if a successor has since claimed it
    });
    if (!result) throw new EntitlementBusy();
    Object.assign(claim, { etag: result.etag, until, digest });
}

/** Claim each verified snapshot by ETag before running a move. A stale KV response
 * cannot be merged into the next row even when the preceding writer finished. */
export async function withEntitlementWrites<T>(addresses: string[], run: (writes: EntitlementWrites) => Promise<T>): Promise<T> {
    const bucket = env.PRO_BUCKET;
    if (!bucket && import.meta.env.PROD) throw new EntitlementBusy();
    const claims = new Map<string, Claim>();
    let result: T;

    function held(email: string) {
        const c = claims.get(email);
        if (!c || c.until <= Date.now()) throw new EntitlementBusy();
        return c;
    }
    // Check both ends of a move. Extend near expiry before more side effects,
    // including Stripe requests that follow an earlier slow response.
    async function checkpoint() {
        for (const c of claims.values()) {
            held(c.email);
            if (bucket && c.until - Date.now() < LEASE_MS / 2) {
                await replace(bucket, c, Date.now() + LEASE_MS, c.digest);
            }
        }
        for (const email of claims.keys()) held(email);
    }
    try {
        for (const email of [...new Set(addresses)].sort()) {
            const key = `${RECEIPT_PREFIX}${await sha256Hex(email)}.json`;
            const obj = await bucket?.get(key);
            const prev = obj ? await obj.json<Receipt>() : null;
            if (obj && (!prev || !Number.isSafeInteger(prev.until) || prev.until > Date.now()
                || !/^[a-f0-9]{64}$/.test(prev.digest))) throw new EntitlementBusy();
            // Validate first, then claim exactly the version we inspected. A stale
            // cache hit cannot refresh the receipt or overwrite a newer claim.
            const current = await env.SESSION.get(`pro:ent:${email}`, 'json');
            const digest = await sha256Hex(JSON.stringify(current));
            // A KV timeout is ambiguous. A successor must observe the intended
            // row, never the pre-write row, even after the deadline. A missing
            // object is the first guarded write for a legacy address.
            if (prev && (prev.pending === undefined ? prev.digest : prev.pending) !== digest) throw new EntitlementBusy();
            const c: Claim = { key, email, current, etag: obj?.etag ?? '', digest, until: Date.now() + LEASE_MS };
            if (bucket) await replace(bucket, c, c.until, c.digest);
            claims.set(email, c);
        }
        await checkpoint();
        result = await run({
            checkpoint,
            read: (email) => held(email).current,
            async store(email, next) {
                const c = held(email);
                const json = JSON.stringify(next);
                const digest = await sha256Hex(json);
                await checkpoint();
                // Do not issue an indistinguishable in-flight write. A successor
                // could otherwise see its intended value before KV committed it.
                if (digest === c.digest) return;
                // Renew conditionally just before touching KV. A stalled operation
                // that lost its lease cannot resume under another writer's claim.
                if (bucket) await replace(bucket, c, Date.now() + LEASE_MS, c.digest, digest);
                for (const address of claims.keys()) held(address);
                const key = `pro:ent:${email}`;
                try {
                    if (next) await env.SESSION.put(key, json);
                    else await env.SESSION.delete(key);
                } catch (err) {
                    if (throttled(err)) throw new EntitlementBusy();
                    // A timeout can mean KV accepted the write. Keep the intent
                    // and lease until recovery instead of certifying the old row.
                    claims.delete(email);
                    throw err;
                }
                c.current = next;
                c.digest = digest;
            },
        });
    } finally {
        if (bucket) {
            const results = await Promise.allSettled([...claims.values()].map(c => replace(bucket, c, 0, c.digest)));
            // A release outage delays the next attempt. It cannot roll back a
            // completed move or deletion, so do not ask the caller to repeat it.
            if (results.some(r => r.status === 'rejected')) console.warn('[account] guard release deferred');
        }
    }
    return result;
}
