import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// A read the Data API shed (503 + Retry-After: 1, sdv-db admission control) is retried once after SDV_RETRY_503_MS
// (resources/sdv.ts, fetchSDV), the /v1/meta read included, a shed that came back late (it had queued) too. Nothing else
// is: not a 503 with a longer Retry-After (a query timeout or a full pool), not a 429 or another 5xx, and not when the
// wait would outlast the caller's timeout.
const META = 'https://data.sportsdataverse.org/v1/meta';
const SHED = { status: 503, headers: { 'retry-after': '1' } };
type Answer = number | { status: number; headers?: Record<string, string>; tookMs?: number };
let answers: Answer[] = [];
let metaAnswers: Answer[] = [];
const seen: string[] = [];
let metaCalls = 0;
const puts: string[] = [];

// A fake clock: an answer's tookMs is how long the API took to give it.
let clock = 0;
const reply = (a: Answer | undefined, ok: () => Response) => {
    const { status, headers, tookMs } = typeof a === 'number' ? { status: a, headers: undefined, tookMs: 0 } : a ?? { status: 200, headers: undefined, tookMs: 0 };
    clock += tookMs ?? 0;
    return status === 200 ? ok() : new Response('busy', { status, headers });
};
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url) === META) { metaCalls++; return reply(metaAnswers.shift(), () => new Response(JSON.stringify({ leagues: {}, datasets: { 'cfb.schedule': 'v1' } }))); }
        seen.push(String(url));
        return reply(answers.shift(), () => new Response(JSON.stringify({ data: [{ id: 1 }] })));
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, put: async (key: string) => { puts.push(key); }, delete: async () => {} };
    return { env: new Proxy({ SDV_AUTH_TOKEN: 't' }, { get: (t: any, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : t[k]) }) };
});
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'SDV_AUTH_TOKEN' ? 't' : undefined) }));

const load = async () => { vi.resetModules(); return { sdv: await import('../src/resources/sdv'), lg: await import('../src/utils/league') }; };

// The retry's wait, recorded and skipped: setTimeout runs its callback at once.
const delays: number[] = [];
beforeEach(() => {
    seen.length = 0; delays.length = 0; puts.length = 0; metaCalls = 0; answers = []; metaAnswers = []; clock = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => { delays.push(ms ?? 0); fn(); return 0; }) as any);
    for (const m of ['error', 'info', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

// exactly one wait, of SDV_RETRY_503_MS plus at most the jitter
const oneWait = (sdv: { SDV_RETRY_503_MS: number; SDV_RETRY_JITTER_MS: number }) => {
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeGreaterThanOrEqual(sdv.SDV_RETRY_503_MS);
    expect(delays[0]).toBeLessThan(sdv.SDV_RETRY_503_MS + sdv.SDV_RETRY_JITTER_MS);
};
const run = <T>(read: () => Promise<T>): Promise<T | Error> => read().then((v) => v, (e: Error) => e);
const tablePuts = () => puts.filter((k) => !k.startsWith('sdv-meta'));

describe('Data API 503 retry', () => {
    test('a shed read then a 200: the rows, after one retry a second later', async () => {
        const { sdv, lg } = await load();
        answers = [SHED, 200];
        const out = await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, true));
        expect(out).toEqual([{ id: 1 }]);
        expect(seen).toHaveLength(2);
        oneWait(sdv);
    });

    test('shed twice: retried once only, the 503 reaches a strict caller, nothing cached', async () => {
        const { sdv, lg } = await load();
        answers = [SHED, SHED, 200];
        const out = await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, true));
        expect(out).toBeInstanceOf(sdv.SDVRequestError);
        expect((out as InstanceType<typeof sdv.SDVRequestError>).status).toBe(503);
        expect(seen).toHaveLength(2);
        oneWait(sdv);
        expect(tablePuts()).toEqual([]);
    });

    test.each<[string, Answer]>([
        ['a 503 with Retry-After: 5 (a query timeout)', { status: 503, headers: { 'retry-after': '5' } }],
        ['a 503 with no Retry-After', 503],
        ['a 429', { status: 429, headers: { 'retry-after': '1' } }],
        ['a 500', 500], ['a 502', 502], ['a 504', 504],
    ])('%s is not retried', async (_name, answer) => {
        const { sdv, lg } = await load();
        answers = [answer, 200];
        const out = await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, false));
        expect(out).toEqual([]);
        expect(seen).toHaveLength(1);
        expect(delays).toEqual([]);
    });

    test('no retry when the wait would outlast the caller\'s timeout; a retry when it fits', async () => {
        const { sdv, lg } = await load();
        answers = [SHED, 200];
        expect(await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, false, 1000))).toEqual([]);
        expect(seen).toHaveLength(1);
        seen.length = 0; answers = [SHED, 200];
        expect(await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2027' }, 60, false, 5000))).toEqual([{ id: 1 }]);
        expect(seen).toHaveLength(2);
    });

    // ACC-2026-0122 [86] (owner 2026-12-15): a queue-age shed answers after up to SDV_API_MAX_QUEUE_MS (2 s), and a busy
    // process can run the check later still; it is retried when the caller's timeout leaves room for the wait and the read
    test('a shed that came back late is retried when the timeout allows, not when it does not', async () => {
        const { sdv, lg } = await load();
        answers = [{ ...SHED, tookMs: 3000 }, 200];
        expect(await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, false))).toEqual([{ id: 1 }]);
        expect(seen).toHaveLength(2);
        oneWait(sdv);
        seen.length = 0; delays.length = 0; answers = [{ ...SHED, tookMs: 1530 }, 200];
        expect(await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2027' }, 60, false, 6000))).toEqual([{ id: 1 }]);
        expect(seen).toHaveLength(2);
        // 3 s of a 4 s timeout gone: the wait (1-1.5 s) and the read's 0.5 s no longer fit
        seen.length = 0; delays.length = 0; answers = [{ ...SHED, tookMs: 3000 }, 200];
        expect(await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2028' }, 60, false, 4000))).toEqual([]);
        expect(seen).toHaveLength(1);
        expect(delays).toEqual([]);
    });

    test('an errored 503 body does not skip the retry', async () => {
        const { sdv, lg } = await load();
        const broken = new Response(new ReadableStream({ start(c) { c.error(new Error('reset')); } }), { status: 503, headers: { 'retry-after': '1' } });
        const tel = await import('../src/utils/telemetry');
        const real = tel.wrappedFetch;
        let first = true;
        vi.spyOn(tel, 'wrappedFetch').mockImplementation((async (url: string, init?: RequestInit) => {
            if (first && !String(url).endsWith('/meta')) { first = false; seen.push(String(url)); return broken; }
            return (real as any)(url, init);
        }) as any);
        answers = [200];
        expect(await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, true))).toEqual([{ id: 1 }]);
        expect(seen).toHaveLength(2);
    });

    test('a shed /v1/meta read is retried too, so the cache key keeps its ingest stamp', async () => {
        const { sdv } = await load();
        metaAnswers = [SHED, 200];
        expect(await sdv.sdvIngestStamp('cfb', 'schedule')).toBe('v1');
        expect(metaCalls).toBe(2);
        oneWait(sdv);
    });
});
