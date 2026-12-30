import { reservationWritten, versionedObject } from '../utils/r2Quota';

// KV caches answers but separate Workers can see the same miss. Claim the
// digest in private R2 first. The 256 shards contain only digests and expiry
// times, never prompts or answers. Expiry is logical, with pruning on writes.
const MAX_PER_SHARD = 256;
const ATTEMPTS = 4;
const DEADLINE_MS = 2000;
type Claims = Record<string, number>;

// The binding can surface the HTTP status in a field or the error text.
// Never forward the text, object key, or request digest to logs.
export function throttled(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    // A transport failure may describe elapsed time or a prior request.
    // Do not turn an ambiguous write into a second debit based on that text.
    if ('status' in error && error.status != null) return error.status === 429 || error.status === '429';
    if ('code' in error && error.code === 429) return true;
    return error instanceof Error && (/\(10058\)\s*$|too many requests|rate.?limit/i.test(error.message)
        || /(?:^|:\s*)429\s*$|\b(?:http|status)\s+429\b/i.test(error.message));
}

function valid(row: unknown, shard: string): row is Claims {
    return !!row && typeof row === 'object' && !Array.isArray(row) &&
        Object.entries(row).every(([id, until]) => id.startsWith(shard) && /^[0-9a-f]{64}$/.test(id)
            && typeof until === 'number' && Number.isSafeInteger(until) && until > 0);
}

/** Return a release callback only after an acknowledged conditional write.
 * Release only on a known unbilled result. A lost response or abandoned
 * request keeps the guard in place through the retry window. */
export async function reserveRead(bucket: R2Bucket | undefined, id: string, seconds: number) {
    if (!bucket) {
        console.error('season reservation: binding unavailable');
        return null;
    }
    if (!/^[0-9a-f]{64}$/.test(id)) return null;
    // A claim that expires immediately or corrupts the shard is no guard.
    if (!Number.isSafeInteger(seconds) || seconds < 1 || !Number.isSafeInteger(Date.now() + seconds * 1000)) return null;
    const shard = id.slice(0, 2);
    const path = 'quota/season-read/' + shard + '.json';
    const r2 = bucket;
    async function change(expired: () => boolean, release?: number): Promise<number | null> {
        let retried = false;
        for (let i = 0; i < ATTEMPTS && !expired(); i++) {
            const current = await r2.get(path);
            if (current !== null && !versionedObject(current, path)) throw new Error('invalid reservation object');
            const entries: unknown = current ? await current.json() : {};
            if (expired()) return null;
            if (!valid(entries, shard)) throw new Error('invalid shard');
            const now = Date.now();
            for (const [key, end] of Object.entries(entries)) if (end <= now) delete entries[key];
            const expiry = now + seconds * 1000;
            if (!Number.isSafeInteger(expiry)) return null;
            if (release !== undefined) {
                // A delayed release must not remove a successor's claim.
                if (entries[id] !== release) return null;
                delete entries[id];
            } else {
                if (entries[id] || Object.keys(entries).length >= MAX_PER_SHARD) return null;
                entries[id] = expiry;
            }
            const onlyIf = current ? { etagMatches: current.etag } : { etagDoesNotMatch: '*' };
            try {
                const body = JSON.stringify(entries);
                const written = await r2.put(path, body, { onlyIf });
                if (written !== null) {
                    if (!reservationWritten(written, path, body, current?.etag)) throw new Error('unverified reservation');
                    return expiry;
                }
            } catch (error) {
                // R2 limits writes to one per second on a key. Re-read before
                // retrying either operation, still within the original deadline.
                if (expired() || retried || i + 1 >= ATTEMPTS || !throttled(error)) throw error;
                retried = true;
                await new Promise(resolve => setTimeout(resolve, 1050));
            }
        }
        return null;
    }
    async function bounded(release?: number) {
        const action = release === undefined ? 'claim' : 'release';
        let expired = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                change(() => expired, release),
                new Promise<null>(resolve => { timer = setTimeout(() => {
                    console.error('season reservation: ' + action + ' timed out');
                    resolve(null);
                }, DEADLINE_MS); }),
            ]);
        } catch {
            console.error('season reservation: ' + action + ' storage failure');
            return null;
        } finally {
            expired = true;
            clearTimeout(timer);
        }
    }
    const expiry = await bounded();
    return expiry ? async () => { await bounded(expiry); } : null;
}
