import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// A Data API 503 is retried once after SDV_RETRY_503_MS (resources/sdv.ts): sdv-db's admission control sheds an overloaded
// process's reads with 503 + Retry-After: 1, and a second try a second later usually lands. Only a 503, and only once.
const META = 'https://data.sportsdataverse.org/v1/meta';
let statuses: number[] = [];
const seen: string[] = [];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url) === META) return new Response(JSON.stringify({ leagues: {}, datasets: {} }));
        seen.push(String(url));
        const status = statuses.shift() ?? 200;
        return status === 200 ? new Response(JSON.stringify({ data: [{ id: 1 }] })) : new Response('busy', { status });
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, put: async () => {}, delete: async () => {} };
    return { env: new Proxy({ SDV_AUTH_TOKEN: 't' }, { get: (t: any, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : t[k]) }) };
});
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'SDV_AUTH_TOKEN' ? 't' : undefined) }));

const load = async () => { vi.resetModules(); return { sdv: await import('../src/resources/sdv'), lg: await import('../src/utils/league') }; };

// The retry's wait, recorded and skipped: setTimeout runs its callback at once.
const delays: number[] = [];
beforeEach(() => {
    seen.length = 0; delays.length = 0;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => { delays.push(ms ?? 0); fn(); return 0; }) as any);
    for (const m of ['error', 'info', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const run = <T>(read: () => Promise<T>): Promise<T | Error> => read().then((v) => v, (e: Error) => e);

describe('Data API 503 retry', () => {
    test('a 503 then a 200: the rows, after one retry a second later', async () => {
        const { sdv, lg } = await load();
        statuses = [503, 200];
        const out = await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, true));
        expect(out).toEqual([{ id: 1 }]);
        expect(seen).toHaveLength(2);
        expect(delays).toEqual([sdv.SDV_RETRY_503_MS]);
    });

    test('two 503s: retried once only, then the 503 reaches a strict caller', async () => {
        const { sdv, lg } = await load();
        statuses = [503, 503, 200];
        const out = await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, true));
        expect(out).toBeInstanceOf(sdv.SDVRequestError);
        expect((out as InstanceType<typeof sdv.SDVRequestError>).status).toBe(503);
        expect(seen).toHaveLength(2);
        expect(delays).toEqual([sdv.SDV_RETRY_503_MS]);
    });

    test.each([429, 500, 502, 504])('a %i is not retried', async (status) => {
        const { sdv, lg } = await load();
        statuses = [status, 200];
        const out = await run(() => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'schedule', { season: '2026' }, 60, false));
        expect(out).toEqual([]);
        expect(seen).toHaveLength(1);
        expect(delays).toEqual([]);
    });
});
