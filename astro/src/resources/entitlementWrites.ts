import { env } from 'cloudflare:workers';
import { parseHold, type Hold } from '../utils/billing';
import type { EntitlementRow } from '../utils/entitlements';

// KV stores entitlement rows and subscription holds. An R2 object contains only a random generation, a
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

interface Receipt { until: number; digest: string; pending?: string; version?: number; released?: boolean }
interface Snapshot extends Receipt { key: string; etag: string; current: unknown; protectHolds: boolean }
interface Claim extends Snapshot { email: string }

export interface EntitlementWrites {
    checkpoint(): Promise<void>;
    read(email: string): unknown;
    store(email: string, next: EntitlementRow | null): Promise<void>;
}

// Only an explicit throttle proves the write was refused. A transport
// timeout must never clear an outstanding intent or trigger a blind retry.
function throttled(err: unknown): boolean {
    return (err as { status?: number } | null)?.status === 429
        || (err instanceof Error && /^(?:(?:KV (?:PUT|DELETE) failed: |HTTP )?429(?: Too Many Requests)?|429: Too Many Requests)$/i.test(err.message.trim()));
}

async function replace(bucket: R2Bucket, claim: Snapshot, until: number, digest: string, pending?: string) {
    // The preceding Worker already checks the address receipt's deadline.
    // During a rolling deploy it must defer after a hold-aware release. This
    // Worker can reclaim that same released generation immediately by ETag.
    const released = until === 0;
    const deadline = released && claim.protectHolds ? Date.now() + LEASE_MS : until;
    const body = JSON.stringify({ version: 2, released, until: deadline, digest, pending, nonce: crypto.randomUUID() });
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

async function snapshot(identity: string, rowKey: string): Promise<Snapshot> {
    const bucket = env.PRO_BUCKET;
    if (!bucket && import.meta.env.PROD) throw new EntitlementBusy();
    const key = `${RECEIPT_PREFIX}${await sha256Hex(identity)}.json`;
    const obj = await bucket?.get(key);
    const prev = obj ? await obj.json<Receipt>() : null;
    const released = prev?.version === 2 && prev.released === true && prev.pending === undefined;
    if (obj && (!prev || !Number.isSafeInteger(prev.until) || (!released && prev.until > Date.now())
        || !/^[a-f0-9]{64}$/.test(prev.digest))) throw new EntitlementBusy();
    // A previous-version owner may just have committed a hold without
    // leaving a hold receipt. Allow one lease for replication before claiming.
    if (obj && prev?.version !== 2 && !(obj.uploaded.getTime() + LEASE_MS <= Date.now())) throw new EntitlementBusy();
    // Validate first, then claim exactly the version we inspected. A stale
    // cache hit cannot refresh the receipt or overwrite a newer claim.
    const current = await env.SESSION.get(rowKey, 'json');
    const digest = await sha256Hex(JSON.stringify(current));
    // A KV timeout is ambiguous. A successor must observe the intended
    // row, never the pre-write row, even after the deadline. A missing
    // object is the first guarded write for a legacy address.
    if (prev && (prev.pending === undefined ? prev.digest : prev.pending) !== digest) throw new EntitlementBusy();
    return { key, current, etag: obj?.etag ?? '', digest, until: Date.now() + LEASE_MS,
        protectHolds: released && prev.until > Date.now() };
}

async function release(bucket: R2Bucket, claim: Snapshot) {
    // A release outage delays the next attempt. A committed operation still succeeded.
    try { await replace(bucket, claim, 0, claim.digest); }
    catch { console.warn('[account] guard release deferred'); }
}

async function holdSnapshot(sub: string) {
    // Follow the subscription across moves. Hash the full KV key to keep
    // this receipt distinct from addresses and avoid exposing the ID.
    const key = `bill:hold:${sub}`;
    const claim = await snapshot(key, key);
    if (!claim.etag) {
        // No digest exists on the first guarded read. A separate bulk read
        // must corroborate the single-key snapshot before it can grant access.
        const rows = await env.SESSION.get([key], 'json');
        if (!rows.has(key) || JSON.stringify(rows.get(key)) !== JSON.stringify(claim.current)) throw new EntitlementBusy();
    }
    return claim;
}

/** For sibling subscriptions or a move, while the owner address is guarded. */
export async function verifiedHold(sub: string): Promise<Hold | null> {
    return parseHold((await holdSnapshot(sub)).current);
}

/** The owner guard serializes access changes. Fence the hold itself before
 * touching KV so a delayed/failed write cannot be mistaken for an empty hold.
 * A read or a duplicate delivery needs no receipt write. */
export async function updateHold(writes: EntitlementWrites, sub: string, change: (current: Hold | null) => Hold | null) {
    const claim = await holdSnapshot(sub);
    await writes.checkpoint();
    const current = parseHold(claim.current);
    const next = parseHold(change(current));
    const json = JSON.stringify(next);
    if (json === JSON.stringify(current)) return next;
    const digest = await sha256Hex(json);
    const bucket = env.PRO_BUCKET;
    if (bucket) await replace(bucket, claim, Date.now() + LEASE_MS, claim.digest, digest);
    try {
        await writes.checkpoint();
        if (claim.until <= Date.now()) throw new EntitlementBusy();
    } catch (err) {
        if (bucket) await release(bucket, claim);
        throw err;
    }
    const key = `bill:hold:${sub}`;
    try {
        if (next) await env.SESSION.put(key, json);
        else await env.SESSION.delete(key);
    } catch (err) {
        // An ambiguous timeout leaves the intent in place until KV confirms
        // the result. Only an explicit refusal permits retry from the old row.
        if (throttled(err) && bucket) await release(bucket, claim);
        throw new EntitlementBusy();
    }
    claim.digest = digest;
    if (bucket) await release(bucket, claim);
    return next;
}

/** Claim each verified snapshot by ETag before running a move. A stale KV response
 * cannot be merged into the next row even when the preceding writer finished. */
export async function withEntitlementWrites<T>(addresses: string[], run: (writes: EntitlementWrites) => Promise<T>, { protectHolds = false } = {}): Promise<T> {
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
            const c: Claim = { ...await snapshot(email, `pro:ent:${email}`), email };
            c.protectHolds ||= protectHolds;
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
        if (bucket) await Promise.all([...claims.values()].map(c => release(bucket, c)));
    }
    return result;
}
