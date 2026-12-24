// KV caches answers but separate Workers can see the same miss. Claim the
// digest in private R2 first. The 256 shards contain only digests and expiry
// times, never prompts or answers. Expiry is logical, with pruning on writes.
const MAX_PER_SHARD = 256;
const ATTEMPTS = 4;
const DEADLINE_MS = 2000;
type Claims = Record<string, number>;

function valid(row: unknown): row is Claims {
    return !!row && typeof row === 'object' && !Array.isArray(row) &&
        Object.entries(row).every(([id, until]) => /^[0-9a-f]{64}$/.test(id) && Number.isSafeInteger(until));
}

/** Return a release callback only after an acknowledged conditional write.
 * Release only on a known unbilled result. A lost response or abandoned
 * request keeps the guard in place through the retry window. */
export async function reserveRead(bucket: R2Bucket | undefined, id: string, seconds: number) {
    if (!bucket || !/^[0-9a-f]{64}$/.test(id)) return null;
    const path = 'quota/season-read/' + id.slice(0, 2) + '.json';
    const r2 = bucket;
    async function change(expired: () => boolean, release?: number): Promise<number | null> {
        for (let i = 0; i < ATTEMPTS && !expired(); i++) {
            const current = await r2.get(path);
            const entries: unknown = current ? await current.json() : {};
            if (expired() || !valid(entries)) return null;
            const now = Date.now();
            for (const [key, end] of Object.entries(entries)) if (end <= now) delete entries[key];
            const expiry = now + seconds * 1000;
            if (release !== undefined) {
                // A delayed release must not remove a successor's claim.
                if (entries[id] !== release) return null;
                delete entries[id];
            } else {
                if (entries[id] || Object.keys(entries).length >= MAX_PER_SHARD) return null;
                entries[id] = expiry;
            }
            const onlyIf = current ? { etagMatches: current.etag } : { etagDoesNotMatch: '*' };
            if (await r2.put(path, JSON.stringify(entries), { onlyIf })) return expiry;
        }
        return null;
    }
    async function bounded(release?: number) {
        let expired = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                change(() => expired, release),
                new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), DEADLINE_MS); }),
            ]);
        } catch {
            return null;
        } finally {
            expired = true;
            clearTimeout(timer);
        }
    }
    const expiry = await bounded();
    return expiry ? async () => { await bounded(expiry); } : null;
}
