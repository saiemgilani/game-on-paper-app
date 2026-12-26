import { beforeEach, describe, expect, test, vi } from 'vitest';
// A player route has no /v1/meta entry of its own, so its reads were keyed unversioned and a missing player's 404 was
// kept an hour at most: a crawler revisiting 46k such ids asked sdv-db again almost every time (2026-12-12). The
// seasons and splits routes are now keyed by the ingest stamps of the tables they read (resources/sdv.ts
// PLAYER_ROUTE_TABLES), so the 404 is kept a day and dropped the moment one of those tables ingests. A percentile
// ladder's empty cohort is cached half an hour; the ladders' keys are unchanged.
const META = 'https://data.sportsdataverse.org/v1/meta';
const STAMPS = {
    'cfb.passing': '2026-12-11T15:37:00+00:00', 'cfb.rushing': '2026-12-11T15:38:00+00:00',
    'cfb.receiving': '2026-12-11T15:37:30+00:00', 'cfb.pbp': '2026-12-11T19:16:00+00:00',
    'cfb.rosters': '2026-12-11T19:16:30+00:00',
    'nfl.passing': '2026-12-11T21:59:38+00:00', 'nfl.rushing': '2026-12-11T21:59:45+00:00',
    'nfl.receiving': '2026-12-11T21:59:52+00:00', 'nfl.pbp': '2026-12-11T21:58:22+00:00',
    'nfl.players': '2026-12-11T21:00:34+00:00', 'nfl.rosters': '2026-12-11T21:58:38+00:00',
};
const seen: string[] = [];
let metaBody: { leagues: object; datasets: Record<string, string> } = { leagues: {}, datasets: { ...STAMPS } };
let tableStatus = 404;
let notFoundBody = '';
let found = '';
let notFoundHeaders: Record<string, string> = {};
const store = new Map<string, string>();
const puts: { key: string; ttl?: number }[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        seen.push(String(url));
        if (String(url) === META) return new Response(JSON.stringify(metaBody));
        if (tableStatus === 200) return new Response(found || JSON.stringify({ data: [{ season: 2025 }] }));
        return new Response(notFoundBody, { status: tableStatus, headers: notFoundHeaders });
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
const load = async () => { vi.resetModules(); return await import('../src/resources/sdv'); };
const tableCalls = () => seen.filter((u) => u !== META).length;
const tablePuts = () => puts.filter((p) => !p.key.startsWith('sdv-meta')).map((p) => p.ttl);
/** A new ingest: a new meta payload that a fresh isolate reads past the shared copy. */
const ingest = async (datasets: Record<string, string>) => {
    metaBody = { leagues: {}, datasets: { ...metaBody.datasets, ...datasets } };
    for (const k of [...store.keys()]) if (k.startsWith('sdv-meta')) store.delete(k);
    return load();
};
beforeEach(() => {
    seen.length = 0; puts.length = 0; store.clear();
    metaBody = { leagues: {}, datasets: { ...STAMPS } };
    tableStatus = 404; found = '';
    notFoundHeaders = {};
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
describe('player seasons and splits are keyed by the tables they read', () => {
    test('a player with no season rows: one Data API call, kept a day, read again after a season-table ingest', async () => {
        notFoundBody = '{"detail":"no cfb season rows for ESPN id 5092486"}';
        let sdv = await load();
        expect(await sdv.retrievePlayerSeasons('5092486')).toEqual([]);
        expect(await sdv.retrievePlayerSeasons('5092486')).toEqual([]);
        expect(tableCalls()).toBe(1);
        expect(tablePuts()).toEqual([86_400]);
        sdv = await ingest({ 'cfb.rushing': '2026-12-12T15:38:00+00:00' });
        tableStatus = 200;
        expect(await sdv.retrievePlayerSeasons('5092486')).toEqual([{ season: 2025 }]);
        expect(tableCalls()).toBe(2);
        expect(await sdv.retrievePlayerSeasons('5092486')).toEqual([{ season: 2025 }]);  // the 200, under the new key
        expect(tableCalls()).toBe(2);
    });
    test.each(['cfb.passing', 'cfb.rushing', 'cfb.receiving'])('a %s ingest moves the seasons key', async (table) => {
        notFoundBody = '{"detail":"no cfb season rows for ESPN id 7"}';
        let sdv = await load();
        await sdv.retrievePlayerSeasons('7');
        sdv = await ingest({ [table]: '2026-12-12T23:00:00+00:00' });
        await sdv.retrievePlayerSeasons('7');
        expect(tableCalls()).toBe(2);
    });
    test('a pbp ingest does not move the seasons key', async () => {
        notFoundBody = '{"detail":"no cfb season rows for ESPN id 1"}';
        let sdv = await load();
        await sdv.retrievePlayerSeasons('1');
        sdv = await ingest({ 'cfb.pbp': '2026-12-12T19:16:00+00:00' });
        await sdv.retrievePlayerSeasons('1');
        expect(tableCalls()).toBe(1);
    });
    test('splits with no plays: kept a day under the pbp stamp, read again after a pbp ingest', async () => {
        notFoundBody = '{"detail":"no cfb plays for ESPN id 5229537 in 2026"}';
        let sdv = await load();
        expect(await sdv.retrievePlayerSplits('5229537', 2026)).toEqual([]);
        expect(await sdv.retrievePlayerSplits('5229537', 2026)).toEqual([]);
        expect(tableCalls()).toBe(1);
        expect(tablePuts()).toEqual([86_400]);
        sdv = await ingest({ 'cfb.rosters': '2026-12-12T19:16:30+00:00' });  // not a table splits reads
        await sdv.retrievePlayerSplits('5229537', 2026);
        expect(tableCalls()).toBe(1);
        sdv = await ingest({ 'cfb.pbp': '2026-12-12T19:16:00+00:00' });
        await sdv.retrievePlayerSplits('5229537', 2026);
        expect(tableCalls()).toBe(2);
    });
    test.each(['nfl.players', 'nfl.rosters'])('NFL also keys on the ESPN-to-gsis crosswalk: a %s ingest moves seasons and splits', async (table) => {
        notFoundBody = '{"detail":"no nfl player with ESPN id 15960"}';
        let sdv = await load();
        for (let i = 0; i < 2; i++) {
            await sdv.retrievePlayerSeasons('15960', 'nfl');
            await sdv.retrievePlayerSplits('15960', 2026, 'nfl');
        }
        expect(tableCalls()).toBe(2);
        sdv = await ingest({ [table]: '2026-12-12T21:00:00+00:00' });
        await sdv.retrievePlayerSeasons('15960', 'nfl');
        await sdv.retrievePlayerSplits('15960', 2026, 'nfl');
        expect(tableCalls()).toBe(4);
    });
    test('a 404 sdv-db answered from its own miss cache (X-SDV-Cache: hit) is held only KV\'s minute (its age is unknown), not the day', async () => {
        notFoundBody = '{"detail":"no cfb season rows for ESPN id 8"}';
        notFoundHeaders = { 'X-SDV-Cache': 'hit' };
        const sdv = await load();
        await sdv.retrievePlayerSeasons('8');
        expect(tablePuts()).toEqual([60]);
    });
    test.each([['nfl.passing', 1], ['nfl.rushing', 1], ['nfl.receiving', 1], ['nfl.pbp', 0]] as const)(
        'NFL seasons keep their own season tables too: a %s ingest re-asks %i time(s)', async (table, more) => {
            notFoundBody = '{"detail":"no nfl season rows for ESPN id 15961"}';
            let sdv = await load();
            await sdv.retrievePlayerSeasons('15961', 'nfl');
            sdv = await ingest({ [table]: '2026-12-12T22:00:00+00:00' });
            await sdv.retrievePlayerSeasons('15961', 'nfl');
            expect(tableCalls()).toBe(1 + more);
        });
    test('NFL splits keep pbp too: a pbp ingest moves the key', async () => {
        notFoundBody = '{"detail":"no nfl plays for ESPN id 15962 in 2026"}';
        let sdv = await load();
        await sdv.retrievePlayerSplits('15962', 2026, 'nfl');
        sdv = await ingest({ 'nfl.pbp': '2026-12-12T22:00:00+00:00' });
        await sdv.retrievePlayerSplits('15962', 2026, 'nfl');
        expect(tableCalls()).toBe(2);
    });
    test('splits without a season read more tables, so they stay unversioned', async () => {
        const sdv = await load();
        expect(await sdv.endpointStamp('cfb', 'players/1/splits')).toBeUndefined();
        expect(await sdv.endpointStamp('cfb', 'players/1/splits', new URLSearchParams({ season: '2026' }))).toBe(STAMPS['cfb.pbp']);
    });
    test('meta missing one of the tables: the unversioned key, an hour at most, as before', async () => {
        notFoundBody = '{"detail":"no cfb season rows for ESPN id 2"}';
        const { 'cfb.receiving': _, ...rest } = STAMPS;
        metaBody = { leagues: {}, datasets: rest };
        const sdv = await load();
        await sdv.retrievePlayerSeasons('2');
        expect(tablePuts()).toEqual([3_600]);
    });
    test('the identity route stays unversioned: a new player shows within the hour', async () => {
        notFoundBody = '{"detail":"no cfb player with ESPN id 3"}';
        const sdv = await load();
        expect(await sdv.retrievePlayer('3')).toBeNull();
        expect(tablePuts()).toEqual([3_600]);
    });
});
describe('the one-call page read is keyed by every table its identity and rows come from', () => {
    const extra = { 'cfb.player_box': '2026-12-11T15:39:00+00:00', 'nfl.player_stats': '2026-12-11T21:57:00+00:00' };
    const tables = {
        cfb: ['cfb.passing', 'cfb.rushing', 'cfb.receiving', 'cfb.pbp', 'cfb.rosters', 'cfb.player_box'],
        nfl: ['nfl.passing', 'nfl.rushing', 'nfl.receiving', 'nfl.pbp', 'nfl.player_stats', 'nfl.players', 'nfl.rosters'],
    } as const;
    test.each(['cfb', 'nfl'] as const)('%s: a missing player is one call a day, asked again after any of them ingests', async (league) => {
        notFoundBody = `{"detail":"no ${league} player with ESPN id 4"}`;
        let sdv = await ingest(extra);
        for (let i = 0; i < 2; i++) expect(await sdv.retrievePlayerPage('4', league, 2025)).toBeNull();
        expect(tableCalls()).toBe(1);
        expect(tablePuts()).toEqual([86_400]);
        for (const [i, table] of tables[league].entries()) {
            sdv = await ingest({ [table]: `2026-12-12T0${i}:00:00+00:00` });
            await sdv.retrievePlayerPage('4', league, 2025);
            expect(tableCalls(), table).toBe(2 + i);
        }
    });
    test('meta missing one of them: the unversioned key, the 404 an hour at most', async () => {
        notFoundBody = '{"detail":"no cfb player with ESPN id 5"}';
        const sdv = await load(); // no cfb.player_box
        expect(await sdv.retrievePlayerPage('5')).toBeNull();
        expect(tablePuts()).toEqual([3_600]);
    });
    test('a 404 for the route itself (an API that does not serve it yet) is never cached', async () => {
        notFoundBody = '{"detail":"Not Found"}';
        const sdv = await ingest(extra);
        expect(await sdv.retrievePlayerPage('6')).toBeUndefined();
        expect(tablePuts()).toEqual([]);
    });
});
describe('how long a found player page is kept', () => {
    const answer = '{"player":{"espn_id":"4","name":"A","seasons":[2025]},"seasons":[],"games":[],"splits":[]}';
    test('a day under the ingest stamps; six hours when meta lacks one of its tables, since no ingest would move that key', async () => {
        tableStatus = 200; found = answer;
        let sdv = await ingest({ 'cfb.player_box': '2026-12-11T15:39:00+00:00' });
        for (let i = 0; i < 2; i++) expect(await sdv.retrievePlayerPage('4', 'cfb', 2025)).toMatchObject({ player: { name: 'A' } });
        expect(tableCalls()).toBe(1);
        sdv = await ingest({ 'cfb.pbp': '2026-12-12T19:16:00+00:00' });
        await sdv.retrievePlayerPage('4', 'cfb', 2025);
        expect(tableCalls()).toBe(2);
        delete metaBody.datasets['cfb.player_box'];
        sdv = await ingest({});
        await sdv.retrievePlayerPage('4', 'cfb', 2025);
        expect(tablePuts()).toEqual([86_400, 86_400, 21_600]);
    });
});
describe('a percentile ladder\'s empty cohort is cached half an hour', () => {
    const empties = [
        '{"detail":"no cfb player-games for {\'season\': 2026}"}',
        '{"detail":"only 12 cfb player-games for {\'season\': 2026, \'position_group\': \'TE\', \'min_plays\': 5} (< 30)"}',
        '{"detail":"no cfb split with >= 30 player-seasons for {\'season\': 2026, \'min_plays\': 10}"}',
    ];
    test.each(empties)('%s: one call, kept half an hour', async (body) => {
        notFoundBody = body;
        const sdv = await load();
        const read = () => body.includes('split with')
            ? sdv.retrievePlayerSplitPercentiles(2026)
            : sdv.retrievePlayerGamePercentiles(2026, 'cfb', body.includes('TE') ? 'TE' : null, body.includes('TE') ? 5 : 0);
        expect(await read()).toEqual({});
        expect(await read()).toEqual({});
        expect(tableCalls()).toBe(1);
        expect(tablePuts()).toEqual([1_800]);
    });
    test('the ladders keep their key: a pbp or rosters ingest does not re-ask', async () => {
        notFoundBody = empties[0];
        let sdv = await load();
        await sdv.retrievePlayerGamePercentiles(2026);
        sdv = await ingest({ 'cfb.pbp': '2026-12-12T19:16:00+00:00', 'cfb.rosters': '2026-12-12T19:16:30+00:00' });
        await sdv.retrievePlayerGamePercentiles(2026);
        expect(tableCalls()).toBe(1);
    });
    test('an empty-cohort body on any other route is not cached as one', async () => {
        notFoundBody = empties[0];
        metaBody = { leagues: {}, datasets: {} };
        const sdv = await load();
        await sdv.retrievePlayerSeasons('9');
        expect(tablePuts()).toEqual([]);
    });
    test('any other ladder 404 (the route not deployed, an unknown league, a proxy page) is never cached', async () => {
        for (const body of ['{"detail":"Not Found"}', '{"detail":"no player index for league \'cfb\'"}', '<html>404</html>']) {
            notFoundBody = body;
            const sdv = await load();
            await sdv.retrievePlayerGamePercentiles(2026);
        }
        expect(tablePuts()).toEqual([]);
    });
});
