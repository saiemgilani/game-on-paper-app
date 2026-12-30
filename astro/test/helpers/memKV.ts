// An in-memory Workers KV for tests that write: honours expirationTtl against
// Date.now(), so vi.setSystemTime can expire a key, and keeps put()'s metadata for list()
// and getWithMetadata(). `memEnv` stands in for the
// `cloudflare:workers` env: SESSION is this KV, every *_CACHE binding the stub's
// always-miss KV, PRO_BUCKET an empty in-memory R2 (memR2), anything else undefined.
export function memKV() {
    const m = new Map<string, { v: string; exp?: number; meta?: unknown }>();
    const live = (k: string) => {
        const e = m.get(k);
        return e && (e.exp === undefined || e.exp > Date.now()) ? e : null;
    };
    return {
        m,
        async get(k: string | string[], type?: string): Promise<any> {
            // a bulk read: a Map of every key asked for, null where there is no value
            if (Array.isArray(k)) return new Map(await Promise.all(k.map(async (x) => [x, await this.get(x, type)] as const)));
            const e = live(k);
            return e ? (type === 'json' ? JSON.parse(e.v) : e.v) : null;
        },
        async put(k: string, v: string, o?: { expirationTtl?: number; metadata?: unknown }) {
            m.set(k, { v, exp: o?.expirationTtl ? Date.now() + o.expirationTtl * 1000 : undefined, meta: o?.metadata });
        },
        async delete(k: string) { m.delete(k); },
        async list({ prefix = '' }: { prefix?: string; cursor?: string } = {}) {
            // sorted by name and metadata round-tripped through JSON, as the real binding does
            return { keys: [...m.keys()].sort().filter((k) => k.startsWith(prefix) && live(k)).map((name) => ({ name, ...(m.get(name)!.meta !== undefined ? { metadata: JSON.parse(JSON.stringify(m.get(name)!.meta)) } : {}) })), list_complete: true };
        },
        async getWithMetadata(k: string) { return { value: await this.get(k), metadata: live(k)?.meta ?? null }; },
    };
}

/** An in-memory R2 bucket with R2's conditional put: `onlyIf.etagMatches` / `etagDoesNotMatch: '*'`
 * fail with null, as the real binding does. Set `lag` (ms) to hold every read that long, so
 * parallel callers all read before any of them writes: the race a real bucket allows. Set
 * `pageSize` to make list() truncate, with R2's key-ordered cursor (it resumes after the last
 * key returned, so deleting a page between calls skips nothing). */
function memR2() {
    const m = new Map<string, { v: string; etag: string; uploaded: Date }>();
    let n = 0;
    return {
        m,
        lag: 0,
        pageSize: Infinity,
        async head(k: string) {
            const e = m.get(k);
            return e ? { key: k, size: new TextEncoder().encode(e.v).byteLength, etag: e.etag, uploaded: e.uploaded } : null;
        },
        async get(k: string) {
            const e = m.get(k);  // read now, answer after the lag
            // A zero-delay Windows timer can cost an entire clock tick per read.
            if (this.lag > 0) await new Promise((r) => setTimeout(r, this.lag));
            else await Promise.resolve();
            return e ? { key: k, size: new TextEncoder().encode(e.v).byteLength, etag: e.etag, uploaded: e.uploaded,
                json: async () => JSON.parse(e.v), text: async () => e.v, body: e.v } : null;
        },
        async put(k: string, v: string, o?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }) {
            const cur = m.get(k);
            const c = o?.onlyIf;
            if (c?.etagMatches !== undefined && cur?.etag !== c.etagMatches) return null;
            if (c?.etagDoesNotMatch === '*' && cur) return null;
            const etag = `e${++n}`;
            m.set(k, { v, etag, uploaded: new Date() });
            return { key: k, etag, size: new TextEncoder().encode(v).byteLength };
        },
        async list({ prefix = '', cursor }: { prefix?: string; cursor?: string } = {}) {
            const all = [...m].filter(([k]) => k.startsWith(prefix) && (cursor === undefined || k > cursor)).sort(([a], [b]) => (a < b ? -1 : 1));
            const objects = all.slice(0, this.pageSize).map(([key, e]) => ({ key, etag: e.etag, uploaded: e.uploaded }));
            const truncated = all.length > objects.length;
            return { objects, truncated, cursor: truncated ? objects.at(-1)!.key : undefined };
        },
        async delete(keys: string | string[]) { for (const k of [keys].flat()) m.delete(k); },
    };
}

export const SESSION = memKV();
export const PRO_BUCKET = memR2();
const miss = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
export const memEnv: Record<string, any> = new Proxy({ SESSION, PRO_BUCKET } as Record<string, any>, {
    get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : k.endsWith('_CACHE') ? miss : undefined),
});
