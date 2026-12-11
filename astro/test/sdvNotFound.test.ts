import { beforeEach, describe, expect, test, vi } from 'vitest';

// A Data API 404 is cached like a hit (resources/sdv.ts, SDV_NOT_FOUND): the next read of the same missing id is
// answered from SDV_API_CACHE, the same way a live 404 is (strict: SDVRequestError 404; else an empty table), for a day
// under an ingest-stamped key and the caller's TTL (60 s to an hour) under the unversioned one. Only an id lookup's
// "no ... ESPN id N" 404 is cached: a route or table sdv-db doesn't serve yet, other 404s, other failures and
// pinned reads never are.
const META = 'https://data.sportsdataverse.org/v1/meta';
const seen: string[] = [];
let metaBody: unknown = { leagues: {}, datasets: { 'cfb.players': '2026-12-06T08:00:00+00:00' } };
let tableStatus = 404;
let notFoundBody = '{"detail":"no cfb player with ESPN id 999"}';
const store = new Map<string, string>();
const puts: { key: string; ttl?: number }[] = [];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        seen.push(String(url));
        if (String(url) === META) return new Response(JSON.stringify(metaBody));
        if (tableStatus === 200) return new Response(JSON.stringify({ data: [{ id: 1 }] }));
        return new Response(tableStatus === 404 ? notFoundBody : 'down', { status: tableStatus });
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = {
        get: async (key: string, type?: string) => {
            const v = store.get(key);
            return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
        },
        put: async (key: string, value: string, opts?: { expirationTtl?: number }) => { puts.push({ key, ttl: opts?.expirationTtl }); store.set(key, value); },
        delete: async (key: string) => { store.delete(key); },
    };
    return { env: new Proxy({ SDV_AUTH_TOKEN: 't' }, { get: (t: any, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : t[k]) }) };
});
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'SDV_AUTH_TOKEN' ? 't' : undefined) }));

const load = async () => { vi.resetModules(); return { sdv: await import('../src/resources/sdv'), lg: await import('../src/utils/league') }; };
const tableCalls = () => seen.filter((u) => u !== META).length;
const tablePuts = () => puts.filter((p) => !p.key.startsWith('sdv-meta'));

beforeEach(() => {
    seen.length = 0; puts.length = 0; store.clear();
    metaBody = { leagues: {}, datasets: { 'cfb.players': '2026-12-06T08:00:00+00:00' } };
    tableStatus = 404;
    notFoundBody = '{"detail":"no cfb player with ESPN id 999"}';
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
});

describe('Data API 404s are cached', () => {
    test('strict: the second read of a missing id is the same 404, from KV, kept a day under a stamped key', async () => {
        const { sdv, lg } = await load();
        const read = () => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 60, true);
        for (let i = 0; i < 2; i++) {
            const e = await read().catch((x) => x);
            expect(e).toBeInstanceOf(sdv.SDVRequestError);
            expect(e.status).toBe(404);
        }
        expect(tableCalls()).toBe(1);
        expect(tablePuts().map((p) => p.ttl)).toEqual([86_400]);
    });

    test('non-strict: an empty table both times, one Data API call; the caller\'s TTL under the unversioned key', async () => {
        metaBody = { leagues: {}, datasets: {} };  // no stamp for this table
        const { sdv, lg } = await load();
        const read = () => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 60);
        expect(await read()).toEqual([]);
        expect(await read()).toEqual([]);
        expect(tableCalls()).toBe(1);
        expect(tablePuts().map((p) => p.ttl)).toEqual([60]);
    });

    test('an unversioned TTL past an hour, or one that depends on the content, is held to an hour', async () => {
        metaBody = { leagues: {}, datasets: {} };
        const { sdv, lg } = await load();
        await sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 7 * 86_400);
        await sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '998' }, () => 7 * 86_400);
        expect(tablePuts().map((p) => p.ttl)).toEqual([3_600, 3_600]);
    });

    test('a missing player (unversioned, read with a day TTL) is kept an hour, so a new player shows soon after his ingest', async () => {
        const { sdv } = await load();
        expect(await sdv.retrievePlayer('999')).toBeNull();
        expect(await sdv.retrievePlayer('999')).toBeNull();
        expect(tableCalls()).toBe(1);
        expect(tablePuts().map((p) => p.ttl)).toEqual([3_600]);
    });

    // ACC-2026-0122: the player page's seasons and splits reads, with the 404 bodies the live Data API answered
    // on 2026-12-11 (a player with no season rows; C.J. Stroud's 2025 splits; NFL id 9's 2025 splits). If sdv-db
    // rewords these, rowMissing stops matching and every repeat miss goes upstream again: this test catches it.
    test('player seasons and splits 404s are cached an hour each, from one Data API call', async () => {
        const reads: [string, (sdv: Awaited<ReturnType<typeof load>>['sdv']) => Promise<unknown[]>][] = [
            ['{"detail":"no cfb season rows for ESPN id 4426514"}', (sdv) => sdv.retrievePlayerSeasons('4426514', 'cfb')],
            ['{"detail":"no cfb plays for ESPN id 4432577 in 2025"}', (sdv) => sdv.retrievePlayerSplits('4432577', 2025, 'cfb')],
            ['{"detail":"no nfl plays for ESPN id 9 in 2025"}', (sdv) => sdv.retrievePlayerSplits('9', 2025, 'nfl')],
        ];
        for (const [body, read] of reads) {
            notFoundBody = body;
            const { sdv } = await load();
            expect([await read(sdv), await read(sdv)]).toEqual([[], []]);
        }
        expect(tableCalls()).toBe(reads.length);
        expect(tablePuts().map((p) => p.ttl)).toEqual([3_600, 3_600, 3_600]);
    });

    test('any 404 but an id lookup\'s (a route or table not served yet, a cohort, a proxy page) is never cached', async () => {
        const bodies = ['{"detail":"Not Found"}', '{"detail":"unknown table cfb.players"}', '{"detail":"unknown schema \'x\'"}',
            '{"detail":"no cfb split with >= 30 player-seasons"}', '{"detail":"no player index for league \'mbb\'"}', '{"detail":["for ESPN id 9"]}', '{}', '<html>404</html>'];
        for (const body of bodies) {
            notFoundBody = body;
            const { sdv, lg } = await load();
            const read = () => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 60);
            expect([await read(), await read()]).toEqual([[], []]);
        }
        expect(tableCalls()).toBe(2 * bodies.length);
        expect(tablePuts()).toEqual([]);
    });

    test('a pinned read never stores a 404, and its render drops the stamp', async () => {
        const { sdv } = await load();
        const pin = sdv.sdvPin('2026-12-06T08:00:00+00:00')!;
        await sdv.retrieveTeamSummaries({ season: 2026, team_id: '1', pin });
        expect(tableCalls()).toBeGreaterThan(0);
        expect(tablePuts()).toEqual([]);
        expect(pin.held).toBe(false);
    });

    test('a 5xx is never cached', async () => {
        tableStatus = 500;  // not a 503: that one is retried once first (sdvRetry503.test.ts)
        const { sdv, lg } = await load();
        const read = () => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 60, true).catch((e) => e.status);
        expect([await read(), await read()]).toEqual([500, 500]);
        expect(tableCalls()).toBe(2);
        expect(tablePuts()).toEqual([]);
    });

    test('a new ingest stamp is a new key, so a row that appears is read at once', async () => {
        const { sdv, lg } = await load();
        const read = () => sdv.retrieveRowsFrom(lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 60);
        expect(await read()).toEqual([]);
        expect(await read()).toEqual([]);
        expect(tableCalls()).toBe(1);  // the 404 is held under the first stamp
        metaBody = { leagues: {}, datasets: { 'cfb.players': '2026-12-07T08:00:00+00:00' } };
        tableStatus = 200;
        for (const k of [...store.keys()]) if (k.startsWith("sdv-meta")) store.delete(k);  // the shared meta copy expired
        const fresh = await load();  // a fresh isolate reads meta again
        expect(await fresh.sdv.retrieveRowsFrom(fresh.lg.leagueSource('cfb'), 'players', { espn_id: '999' }, 60)).toEqual([{ id: 1 }]);
        expect(tableCalls()).toBe(2);
    });
});
