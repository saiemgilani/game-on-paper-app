import { beforeEach, describe, expect, test, vi } from 'vitest';

// The season target tree's read ('season-target-tree'): one team's season of adv_player_usage rows,
// and null (never a short season) on any failure. Every request goes through the mocked wrappedFetch.
const seen: string[] = [];
const puts: { key: string; ttl: number | undefined }[] = [];
let respond: () => Response = () => new Response(JSON.stringify({ data: [{ game_id: 1 }], next: null }), { status: 200 });

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    // no `datasets` in /v1/meta keeps the read on its unversioned key
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        return respond();
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = {
        get: async () => null,
        getWithMetadata: async () => ({ value: null, metadata: null }),
        put: async (key: string, _value: string, opts?: { expirationTtl?: number }) => { puts.push({ key, ttl: opts?.expirationTtl }); },
        delete: async () => {},
    };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});

beforeEach(() => {
    seen.length = 0;
    puts.length = 0;
    respond = () => new Response(JSON.stringify({ data: [{ game_id: 1 }], next: null }), { status: 200 });
});

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ game_id: i }));

describe('retrieveTeamSeasonUsage', () => {
    test('the staging NFL usage room compares two splits from one team read excluding preseason', async () => {
        const { retrieveTeamSeasonUsage } = await import('../src/resources/sdv');
        const { nflUsageRoom } = await import('../src/features/nflUsageRoom');
        const data = [71, 72].map((game_id, i) => ({
            game_id, player_id: 1, player_name: 'Sample Player', position_group: 'WR',
            targets: i + 1, team_targets: 4, target_epa: i - 1,
        }));
        respond = () => Response.json({ data, next: null });
        const locals = { preview: true, plus: { email: 'demo@example.invalid', tier: 'plus' as const, expires: '2099-01-01' } };
        const query = new URLSearchParams({ team: '51', season: '2026', first: '71', second: '72' });
        const res = await nflUsageRoom(locals, query, retrieveTeamSeasonUsage);
        expect(seen).toHaveLength(1);
        const request = new URL(seen[0]);
        expect(request.pathname).toBe('/v1/nfl/adv_player_usage');
        expect(Object.fromEntries(request.searchParams)).toMatchObject({
            season: '2026', pos_team_id: '51', season_type__gte: '2',
        });
        expect(await res.json()).toMatchObject({
            first: { players: [{ targetShare: 0.25 }] }, second: { players: [{ targetShare: 0.5 }] },
        });
    });

    test("one team's season, the tree's columns, limit 2000, a three-day KV entry", async () => {
        const sdv = await import('../src/resources/sdv');
        const { SEASON_USAGE_COLUMNS } = await import('../src/utils/seasonTargetTree');
        expect(await sdv.retrieveTeamSeasonUsage(2025, '333', 'cfb')).toEqual([{ game_id: 1 }]);
        expect(seen).toHaveLength(1);
        const u = new URL(seen[0]);
        expect(u.origin + u.pathname).toBe('https://data.sportsdataverse.org/v1/cfb/adv_player_usage');
        expect([...u.searchParams.keys()].sort()).toEqual(['limit', 'pos_team_id', 'season', 'select']);
        expect(u.searchParams.get('season')).toBe('2025');
        expect(u.searchParams.get('pos_team_id')).toBe('333');
        expect(u.searchParams.get('limit')).toBe('2000');
        expect(decodeURIComponent(u.searchParams.get('select')!).split(',')).toEqual(SEASON_USAGE_COLUMNS);
        expect(puts.map((p) => p.ttl)).toEqual([60 * 60 * 24 * 3]);
    });

    // nfl/adv_player_usage holds the 49 preseason games of 2026 (season_type 1); the tree is a season's
    test("the NFL read leaves the preseason out, with and without target_epa; college has none to leave out", async () => {
        const sdv = await import('../src/resources/sdv');
        await sdv.retrieveTeamSeasonUsage(2026, '12', 'nfl');
        await sdv.retrieveTeamSeasonUsage(2026, '12', 'nfl', true);
        await sdv.retrieveTeamSeasonUsage(2026, '333', 'cfb');
        expect(seen.map((s) => new URL(s).searchParams.get('season_type__gte'))).toEqual(['2', '2', null]);
    });

    test("'target-tree-epa': target_epa is selected only when asked for, in either league", async () => {
        const sdv = await import('../src/resources/sdv');
        const { SEASON_USAGE_COLUMNS } = await import('../src/utils/seasonTargetTree');
        await sdv.retrieveTeamSeasonUsage(2025, '333', 'cfb', true);
        await sdv.retrieveTeamSeasonUsage(2025, '12', 'nfl');
        await sdv.retrieveTeamSeasonUsage(2025, '12', 'nfl', true);
        const selects = seen.map((s) => decodeURIComponent(new URL(s).searchParams.get('select')!).split(','));
        expect(selects).toEqual([[...SEASON_USAGE_COLUMNS, 'target_epa'], [...SEASON_USAGE_COLUMNS], [...SEASON_USAGE_COLUMNS, 'target_epa']]);
        expect(new URL(seen[2]).pathname).toBe('/v1/nfl/adv_player_usage');
        expect(SEASON_USAGE_COLUMNS).not.toContain('target_epa');
    });

    test("nfl's table before its reload with target_epa (400): read again without it, the tree uncoloured", async () => {
        const sdv = await import('../src/resources/sdv');
        const { SEASON_USAGE_COLUMNS } = await import('../src/utils/seasonTargetTree');
        const selectOf = (s: string) => decodeURIComponent(new URL(s).searchParams.get('select')!).split(',');
        respond = () => selectOf(seen[seen.length - 1]).includes('target_epa')
            ? new Response(JSON.stringify({ detail: "unknown select column(s) ['target_epa']" }), { status: 400 })
            : new Response(JSON.stringify({ data: [{ game_id: 8 }], next: null }), { status: 200 });
        expect(await sdv.retrieveTeamSeasonUsage(2025, '12', 'nfl', true)).toEqual([{ game_id: 8 }]);
        expect(seen.map(selectOf)).toEqual([[...SEASON_USAGE_COLUMNS, 'target_epa'], [...SEASON_USAGE_COLUMNS]]);
    });

    test("an API that refuses target_epa (400): the season read again without it, so the tree still draws", async () => {
        const sdv = await import('../src/resources/sdv');
        const { SEASON_USAGE_COLUMNS } = await import('../src/utils/seasonTargetTree');
        const selectOf = (s: string) => decodeURIComponent(new URL(s).searchParams.get('select')!).split(',');
        respond = () => selectOf(seen[seen.length - 1]).includes('target_epa')
            ? new Response(JSON.stringify({ detail: 'unknown select column(s): target_epa' }), { status: 400 })
            : new Response(JSON.stringify({ data: [{ game_id: 7 }], next: null }), { status: 200 });
        expect(await sdv.retrieveTeamSeasonUsage(2023, '333', 'cfb', true)).toEqual([{ game_id: 7 }]);
        expect(seen.map(selectOf)).toEqual([[...SEASON_USAGE_COLUMNS, 'target_epa'], [...SEASON_USAGE_COLUMNS]]);
    });

    test('any other failure of the target_epa read is not retried: null', async () => {
        const sdv = await import('../src/resources/sdv');
        respond = () => new Response('boom', { status: 500 });
        expect(await sdv.retrieveTeamSeasonUsage(2022, '333', 'cfb', true)).toBeNull();
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((s) => new URL(s).searchParams.get('select')!.includes('target_epa'))).toBe(true);
    });

    test('a page with `next`, or a full page, is truncated: null', async () => {
        const sdv = await import('../src/resources/sdv');
        respond = () => new Response(JSON.stringify({ data: rows(10), next: 'cursor' }), { status: 200 });
        expect(await sdv.retrieveTeamSeasonUsage(2025, '333', 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ data: rows(2000), next: null }), { status: 200 });
        expect(await sdv.retrieveTeamSeasonUsage(2025, '12', 'nfl')).toBeNull();
        respond = () => new Response(JSON.stringify({ data: rows(1999), next: null }), { status: 200 });
        expect(await sdv.retrieveTeamSeasonUsage(2024, '12', 'nfl')).toHaveLength(1999);
    });

    test('an error status or a body without a data array: null, and nothing is cached', async () => {
        const sdv = await import('../src/resources/sdv');
        respond = () => new Response('boom', { status: 500 });
        expect(await sdv.retrieveTeamSeasonUsage(2025, '333', 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ error: 'x' }), { status: 200 });
        expect(await sdv.retrieveTeamSeasonUsage(2025, '333', 'cfb')).toBeNull();
        expect(puts).toEqual([]);
    });
});
