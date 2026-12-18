import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest';

// The SDV_API_CACHE key carries each table's ingest stamp from `GET /v1/meta`
// (`datasets["cfb.percentiles"]`), so a re-ingest misses every entry cached
// before it instead of serving pre-ingest numbers for the rest of a 3-day TTL.
// These pin: a new stamp is a new key; a failed or silent meta read falls back
// to the unversioned key (the behaviour before this); and meta is read at most
// once per SDV_META_TTL, shared through KV, never once per request.
const META = 'https://data.sportsdataverse.org/v1/meta';
// The Data API uses a fractional percentile. Replay the published median for each season.
const medians: { data: { season: number; pctile: number }[] } = JSON.parse(gunzipSync(
    readFileSync(new URL('./fixtures/sdv/cfb-medians.json.gz', import.meta.url)),
).toString());
const median = (season: number) => medians.data.filter(row => row.season === season);
const TABLE_URL = 'percentiles?season=2025&pctile=0.5';
const seen: string[] = [];
let meta: () => Response;
let tableStatus = 200;
const store = new Map<string, { value: string; expires: number }>();
const gets: string[] = [];
const puts: { key: string; ttl?: number }[] = [];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        seen.push(String(url));
        if (String(url) === META) return meta();
        if (tableStatus !== 200) return new Response('down', { status: tableStatus });
        const season = Number(new URL(url).searchParams.get('season'));
        return Response.json({ data: median(season) });
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = {
        get: async (key: string, type?: string) => {
            gets.push(key);
            const hit = store.get(key);
            if (!hit || hit.expires <= Date.now()) return null;
            return type === 'json' ? JSON.parse(hit.value) : hit.value;
        },
        put: async (key: string, value: string, opts?: { expirationTtl?: number }) => {
            puts.push({ key, ttl: opts?.expirationTtl });
            store.set(key, { value, expires: Date.now() + (opts?.expirationTtl ?? 1e9) * 1000 });
        },
        delete: async (key: string) => { store.delete(key); },
    };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});

const stamped = (ts: string) => () => new Response(JSON.stringify({ leagues: {}, datasets: { 'cfb.percentiles': ts } }), { status: 200 });
const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map(b => b.toString(16).padStart(2, '0')).join('');
/** the table read's KV key: the last get that is not the meta entry */
const tableKey = () => gets.filter(k => !k.startsWith('sdv-meta')).at(-1)!;
const metaCalls = () => seen.filter(u => u === META).length;
const tableCalls = () => seen.filter(u => u !== META).length;
// a fresh module = a fresh isolate: no in-memory meta, KV (`store`) survives
const load = async () => { vi.resetModules(); return import('../src/resources/sdv'); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-27T12:00:00Z'));
    seen.length = 0; gets.length = 0; puts.length = 0; store.clear();
    meta = stamped('2026-09-27T12:05:07+00:00');
    tableStatus = 200;
});
afterEach(() => { vi.useRealTimers(); });

describe('SDV_API_CACHE key carries the table ingest stamp', () => {
    test('a new ingest stamp produces a different key, and the next read misses the old entry', async () => {
        const sdv = await load();
        await sdv.retrievePercentiles(2025, 0.5);
        const before = tableKey();
        expect(before).not.toBe(await sha256(TABLE_URL));
        expect(before).toBe(await sha256(`${TABLE_URL}#2026-09-27T12:05:07+00:00`));

        // re-ingest; once the stamp's TTL has passed the next read uses a new key
        meta = stamped('2026-09-28T15:00:00+00:00');
        vi.setSystemTime(new Date('2026-09-27T12:05:01Z'));
        await sdv.retrievePercentiles(2025, 0.5);
        const after = tableKey();
        expect(after).not.toBe(before);
        expect(after).toBe(await sha256(`${TABLE_URL}#2026-09-28T15:00:00+00:00`));
        expect(tableCalls()).toBe(2); // the old entry is still in KV, but never read again
    });

    test('a failed meta read falls back to the unversioned key', async () => {
        meta = () => new Response('down', { status: 503 });
        const sdv = await load();
        const rows = await sdv.retrievePercentiles(2025, 0.5);
        expect(rows).toHaveLength(1);
        expect(rows).toEqual(median(2025));
        expect(tableKey()).toBe(await sha256(TABLE_URL));
        expect(puts.some(p => p.key.startsWith('sdv-meta'))).toBe(false); // a failure is never shared
    });

    test('a meta fetch that throws, or a body without datasets, also falls back', async () => {
        meta = () => { throw new Error('network'); };
        let sdv = await load();
        await sdv.retrievePercentiles(2025, 0.5);
        expect(tableKey()).toBe(await sha256(TABLE_URL));

        meta = () => new Response(JSON.stringify({ detail: 'nope' }), { status: 200 });
        sdv = await load();
        await sdv.retrievePercentiles(2025, 0.5);
        expect(tableKey()).toBe(await sha256(TABLE_URL));
    });

    test('the exported stamp is the one keying the rows (what a "Last updated" stamp shows)', async () => {
        const sdv = await load();
        expect(await sdv.sdvIngestStamp('cfb', 'percentiles')).toBe('2026-09-27T12:05:07+00:00');
        await sdv.retrievePercentiles(2025, 0.5);
        expect(tableKey()).toBe(await sha256(`${TABLE_URL}#2026-09-27T12:05:07+00:00`));
        expect(await sdv.sdvIngestStamp('cfb', 'qa')).toBeUndefined();
        expect(metaCalls()).toBe(1); // the stamp rides the read's meta fetch, never its own
    });

    test('a pinned read (the stamp a page will show) keys by it, caches, and holds when no ingest landed', async () => {
        const sdv = await load();
        const pin = sdv.sdvPin(await sdv.sdvIngestStamp('cfb', 'percentiles'))!;
        await sdv.retrievePercentiles(2025, 0.5, undefined, 'cfb', pin);
        const key = await sha256(`${TABLE_URL}#2026-09-27T12:05:07+00:00`);
        expect(tableKey()).toBe(key);
        expect(puts.some(p => p.key === key)).toBe(true);
        expect(pin.held).toBe(true); // the page keeps its stamp
        expect(metaCalls()).toBe(2); // the stamp's read, then one fresh check after the live fetch
    });

    test('an ingest that lands during a pinned miss: rows served, never cached under the stamp, pin dropped', async () => {
        const sdv = await load();
        const pin = sdv.sdvPin(await sdv.sdvIngestStamp('cfb', 'percentiles'))!;
        // a newer ingest commits after the page took its stamp; the in-memory meta still has the old one
        meta = stamped('2026-09-28T15:00:00+00:00');
        const rows = await sdv.retrievePercentiles(2025, 0.5, undefined, 'cfb', pin);
        expect(rows).toHaveLength(1);
        expect(rows).toEqual(median(2025));
        const key = await sha256(`${TABLE_URL}#2026-09-27T12:05:07+00:00`);
        expect(tableKey()).toBe(key); // looked up under the stamp
        expect(puts.some(p => p.key === key)).toBe(false); // newer rows never stored under it
        expect(pin.held).toBe(false); // so the page shows no stamp beside them
    });

    test('the re-pin after a lost pin takes a fresh stamp, and the re-read keys by it, caches, and holds', async () => {
        const sdv = await load();
        const pin = sdv.sdvPin(await sdv.sdvIngestStamp('cfb', 'percentiles'))!;
        meta = stamped('2026-09-28T15:00:00+00:00');
        await sdv.retrievePercentiles(2025, 0.5, undefined, 'cfb', pin);
        expect(pin.held).toBe(false);
        // the isolate's copy still shows the old stamp; only a fresh read sees the ingest
        expect(await sdv.sdvIngestStamp('cfb', 'percentiles')).toBe('2026-09-27T12:05:07+00:00');
        const repin = sdv.sdvPin(await sdv.sdvIngestStamp('cfb', 'percentiles', true))!;
        expect(repin.version).toBe('2026-09-28T15:00:00+00:00');
        await sdv.retrievePercentiles(2025, 0.5, undefined, 'cfb', repin);
        const key = await sha256(`${TABLE_URL}#2026-09-28T15:00:00+00:00`);
        expect(tableKey()).toBe(key);
        expect(puts.some(p => p.key === key)).toBe(true);
        expect(repin.held).toBe(true);
    });

    test('a pinned read that fails cannot confirm its stamp either', async () => {
        const sdv = await load();
        const pin = sdv.sdvPin('2026-09-27T12:05:07+00:00')!;
        meta = stamped('2026-09-27T12:05:07+00:00');
        const failing = vi.spyOn(console, 'error').mockImplementation(() => {});
        tableStatus = 503; // the table read fails; meta answers normally
        expect(await sdv.retrievePercentiles(2025, 0.5, undefined, 'cfb', pin)).toEqual([]);
        expect(pin.held).toBe(false);
        failing.mockRestore();
    });

    test('an unpinned (public) read never makes the fresh check', async () => {
        const sdv = await load();
        await sdv.retrievePercentiles(2025, 0.5);
        expect(metaCalls()).toBe(1);
    });

    test('a table meta does not list keeps the unversioned key', async () => {
        const sdv = await load();
        await sdv.retrieveQaSeason(2025);
        expect(tableKey()).toBe(await sha256('qa?season=2025'));
    });
});

describe('the ingest stamp is cached, not fetched per request', () => {
    test('one meta fetch per SDV_META_TTL per isolate, stored in KV for 5 minutes', async () => {
        const sdv = await load();
        await sdv.retrievePercentiles(2025, 0.5);
        await sdv.retrievePercentiles(2024, 0.5);
        vi.setSystemTime(new Date('2026-09-27T12:04:59Z'));
        await sdv.retrievePercentiles(2023, 0.5);
        expect(metaCalls()).toBe(1);
        expect(puts.filter(p => p.key.startsWith('sdv-meta'))).toEqual([{ key: 'sdv-meta:datasets', ttl: 300 }]);

        vi.setSystemTime(new Date('2026-09-27T12:05:01Z'));
        await sdv.retrievePercentiles(2022, 0.5);
        expect(metaCalls()).toBe(2);
    });

    test('concurrent reads in a fresh isolate share one in-flight meta fetch', async () => {
        const sdv = await load();
        const seasons = [2025, 2024, 2023, 2022, 2021, 2020];
        await Promise.all(seasons.map(s => sdv.retrievePercentiles(s, 0.5)));
        expect(metaCalls()).toBe(1);
        expect(gets.filter(k => k.startsWith('sdv-meta'))).toHaveLength(1);
        expect(tableCalls()).toBe(6);
        // every caller waits for that one read: none falls through to the unversioned
        // (pre-ingest) key while it is in flight
        const versioned = await Promise.all(seasons.map(s => sha256(`percentiles?season=${s}&pctile=0.5#2026-09-27T12:05:07+00:00`)));
        expect(gets.filter(k => !k.startsWith('sdv-meta')).sort()).toEqual(versioned.sort());
    });

    test('a failed meta read is retried once the window has passed', async () => {
        meta = () => new Response('down', { status: 503 });
        const sdv = await load();
        await Promise.all([2025, 2024, 2023].map(s => sdv.retrievePercentiles(s, 0.5)));
        expect(metaCalls()).toBe(1); // concurrent callers share the failure, no per-request retry storm
        const unversioned = await Promise.all([2025, 2024, 2023].map(s => sha256(`percentiles?season=${s}&pctile=0.5`)));
        expect(gets.filter(k => !k.startsWith('sdv-meta')).sort()).toEqual(unversioned.sort());

        meta = stamped('2026-09-27T12:05:07+00:00');
        vi.setSystemTime(new Date('2026-09-27T12:05:01Z'));
        await sdv.retrievePercentiles(2025, 0.5);
        expect(metaCalls()).toBe(2);
        expect(tableKey()).toBe(await sha256(`${TABLE_URL}#2026-09-27T12:05:07+00:00`));
    });

    test('a new isolate reads the stamp from KV instead of the Data API', async () => {
        await (await load()).retrievePercentiles(2025, 0.5);
        await (await load()).retrievePercentiles(2025, 0.5);
        expect(metaCalls()).toBe(1);
        expect(tableCalls()).toBe(1); // same stamp, same key: the second isolate hits the entry
    });
});
