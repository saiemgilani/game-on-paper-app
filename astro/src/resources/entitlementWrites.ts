import { env } from 'cloudflare:workers';
import type { EntitlementRow } from '../utils/entitlements';

// KV is the entitlement store. An R2 object contains only a random generation, a
// deadline and a checksum of the last row (including absence). The daily auth/
// sweep eventually removes idle receipts. Never delete a lock by key: a delayed
// release must not unlock the next worker, even if the row has not changed.
const LEASE_MS = 5 * 60_000;
export class EntitlementBusy extends Error {
    constructor() { super('Account update in progress. Retry shortly.'); }
}

export async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const RECEIPT_PREFIX = 'auth/entwrite/';

// Claim and immediately retire just the object in the sweep listing. If the
// delete fails, this marker is reclaimable after one lease, like a stopped writer.
export async function retireReceipt(bucket: R2Bucket, obj: Pick<R2Object, 'key' | 'etag'>): Promise<boolean> {
    const until = Date.now() + LEASE_MS;
    if (!obj.etag || !await bucket.put(obj.key, JSON.stringify({ until, digest: null, nonce: crypto.randomUUID() }),
        { onlyIf: { etagMatches: obj.etag } })) return false;
    if (Date.now() >= until) return false;
    await bucket.delete(obj.key);
    return true;
}

interface Receipt { until: number; digest: string | null; pending?: string }
interface Claim extends Receipt { key: string; etag: string; email: string; current: unknown }

export interface EntitlementWrites {
    read(email: string): unknown;
    store(email: string, next: EntitlementRow | null): Promise<void>;
}

async function replace(bucket: R2Bucket, claim: Claim, until: number, digest: string | null, pending?: string) {
    const body = JSON.stringify({ until, digest, pending, nonce: crypto.randomUUID() });
    const result = await bucket.put(claim.key, body, {
        onlyIf: claim.etag ? { etagMatches: claim.etag } : { etagDoesNotMatch: '*' },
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
    let releaseFailed = false;
    function held(email: string) {
        const c = claims.get(email);
        if (!c || c.until <= Date.now()) throw new EntitlementBusy();
        return c;
    }
    try {
        for (const email of [...new Set(addresses)].sort()) {
            const key = `${RECEIPT_PREFIX}${await sha256Hex(email)}.json`;
            const obj = await bucket?.get(key);
            const prev = obj ? await obj.json<Receipt>() : { until: 0, digest: null };
            if (!Number.isSafeInteger(prev.until) || prev.until > Date.now()
                || (prev.digest !== null && !/^[a-f0-9]{64}$/.test(prev.digest))) throw new EntitlementBusy();
            // Validate first, then claim exactly the version we inspected. A stale
            // cache hit cannot refresh the receipt or overwrite a newer claim.
            const current = await env.SESSION.get(`pro:ent:${email}`, 'json');
            const digest = await sha256Hex(JSON.stringify(current));
            // A Worker can stop between the KV write and releasing R2. Once its
            // lease expires, only the pre-write or the intended row can recover.
            if (prev.digest && prev.digest !== digest && prev.pending !== digest) throw new EntitlementBusy();
            const c: Claim = { key, email, current, etag: obj?.etag ?? '', digest, until: Date.now() + LEASE_MS };
            if (bucket) await replace(bucket, c, c.until, c.digest);
            claims.set(email, c);
        }
        result = await run({
            read: (email) => held(email).current,
            async store(email, next) {
                const c = held(email);
                const json = JSON.stringify(next);
                const digest = await sha256Hex(json);
                // Renew conditionally just before touching KV. A stalled operation
                // that lost its lease cannot resume under another writer's claim.
                if (bucket) await replace(bucket, c, Date.now() + LEASE_MS, c.digest, digest);
                const key = `pro:ent:${email}`;
                try {
                    if (next) await env.SESSION.put(key, json);
                    else await env.SESSION.delete(key);
                } catch (err) {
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
            releaseFailed = results.some(r => r.status === 'rejected');
        }
    }
    if (releaseFailed) throw new EntitlementBusy();
    return result;
}
