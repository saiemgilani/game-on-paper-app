import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// requestSDVGraphQL (resources/sdv/transport.ts): one POST per document, variables and ingest stamps, held in SDV_API_CACHE;
// the last good answer stands in when the API cannot answer, never when it refused the request.
const h = vi.hoisted(() => ({ stamp: 'v1', answers: [] as (Response | Error)[], posts: [] as { url: string; init: RequestInit }[], kv: new Map<string, string>(), ttl: new Map<string, number>(), kvDown: false }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init: RequestInit) => {
        if (String(url).endsWith('/v1/meta')) return new Response(JSON.stringify({ leagues: {}, datasets: { 'cfb.team_summaries': h.stamp } }));
        h.posts.push({ url: String(url), init });
        const a = h.answers.shift();
        if (!a) throw new Error('no answer left');
        if (a instanceof Error) throw a;
        return a;
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = {
        get: async (k: string, type?: any) => { if (h.kvDown) throw new Error('KV GET failed: 500'); const v = h.kv.get(k) ?? null; return v !== null && (type === 'json' || type?.type === 'json') ? JSON.parse(v) : v; },
        put: async (k: string, v: string, o: { expirationTtl?: number } = {}) => { h.kv.set(k, v); h.ttl.set(k, o.expirationTtl ?? 0); }, delete: async (k: string) => { h.kv.delete(k); },
    };
    return { env: new Proxy({ SDV_AUTH_TOKEN: 't' }, { get: (t: any, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : t[k]) }), waitUntil: () => {} };
});
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'SDV_AUTH_TOKEN' ? 't' : undefined) }));

const ok = (n: number) => new Response(JSON.stringify({ data: { teamSeasons: { n } } }));
const DOC = 'query Teams($a: Int!) { teamSeasons(a: $a) { n } }';
const load = async () => { vi.resetModules(); return (await import('../src/resources/sdv')).requestSDVGraphQL; };
// a new ingest stamp, and the held /v1/meta that would hide it for a while
const loaded = (stamp: string) => { h.stamp = stamp; for (const k of h.kv.keys()) if (k.startsWith('sdv-meta')) h.kv.delete(k); };
const options = { tables: [['cfb', 'team_summaries']] as [string, string][], cacheTTL: 21600, decode: (v: unknown) => (v as { teamSeasons: { n: number } }).teamSeasons.n };

beforeEach(() => {
    h.stamp = 'v1'; h.kvDown = false; h.answers = []; h.posts.length = 0; h.kv.clear(); h.ttl.clear();
    for (const m of ['error', 'info', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as any);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('requestSDVGraphQL', () => {
    test('posts the document and its variables, then answers the same search from the cache whatever the key order', async () => {
        const read = await load();
        h.answers = [ok(7), ok(8)];
        expect(await read(DOC, { a: 1, f: { x: 1, y: 2 } }, options)).toEqual({ data: 7, stale: false });
        expect(h.posts[0].url).toBe('https://data.sportsdataverse.org/v1/graphql');
        expect(h.posts[0].init.method).toBe('POST');
        expect((h.posts[0].init.headers as Record<string, string>).Authorization).toBe('Bearer t');
        expect(JSON.parse(String(h.posts[0].init.body))).toEqual({ query: DOC, variables: { a: 1, f: { x: 1, y: 2 } } });
        expect(await read(DOC, { f: { y: 2, x: 1 }, a: 1 }, options)).toEqual({ data: 7, stale: false });
        expect(h.posts).toHaveLength(1);
        expect(await read(DOC, { a: 2 }, options)).toEqual({ data: 8, stale: false });
    });

    test('a load of the table is a new entry; when the API is down after it, the last good answer stands in', async () => {
        h.answers = [ok(7)];
        await (await load())(DOC, { a: 1 }, options);
        loaded('v2');
        for (const failure of [new Response('busy', { status: 503 }), new Response('x', { status: 500 }), new Response('slow down', { status: 429 }), new Error('network'), new Response('{"data":null,"errors":[{"message":"x"}]}')]) {
            h.answers = [failure];
            expect(await (await load())(DOC, { a: 1 }, options)).toEqual({ data: 7, stale: true });
        }
        h.answers = [ok(9)];
        expect(await (await load())(DOC, { a: 1 }, options)).toEqual({ data: 9, stale: false });
    });

    test('a refused request throws even with a last answer; nothing to stand in throws too', async () => {
        h.answers = [ok(7)];
        await (await load())(DOC, { a: 1 }, options);
        loaded('v2');
        for (const status of [400, 401, 403]) {
            h.answers = [new Response('{"errors":[{"message":"no such field"}]}', { status })];
            await expect((await load())(DOC, { a: 1 }, options)).rejects.toMatchObject({ status });
        }
        h.answers = [new Response('x', { status: 500 })];
        await expect((await load())(DOC, { a: 5 }, options)).rejects.toMatchObject({ status: 500 });
    });

    test('a cache that cannot be read is a miss: the API answers, and its own failure is still the error', async () => {
        const read = await load();
        h.kvDown = true;
        h.answers = [ok(7), new Response('x', { status: 500 })];
        expect(await read(DOC, { a: 1 }, options)).toEqual({ data: 7, stale: false });
        await expect(read(DOC, { a: 2 }, options)).rejects.toMatchObject({ status: 500 });
    });

    test('an answer with errors, or one its reader refuses, is never kept', async () => {
        const read = await load();
        for (const body of ['{"data":{"teamSeasons":{"n":1}},"errors":[{"message":"x"}]}', '{"data":null}', '[]', 'not json']) {
            h.answers = [new Response(body)];
            await expect(read(DOC, { a: 1 }, options)).rejects.toThrow();
        }
        h.answers = [ok(1)];
        await expect(read(DOC, { a: 1 }, { ...options, decode: () => { throw new Error('refused'); } })).rejects.toThrow('refused');
        expect([...h.kv.keys()].filter((k) => !k.startsWith('sdv-meta'))).toEqual([]);
    });
});
