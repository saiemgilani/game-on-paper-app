import { beforeEach, describe, expect, test, vi } from 'vitest';

// retrieveCfbRatings, the Matchup Builder v2 totals read ('cfb-matchup-builder-v2'): the request it sends, and null (not [])
// for a failed or cut-short read, so the page says the score is unavailable instead of caching a page without it.
const seen: string[] = [];
const signals: (AbortSignal | null | undefined)[] = [];
let respond: () => Response = () => new Response('{}', { status: 200 });

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url)); signals.push(init?.signal); return respond();
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});

const ROW = { team_id: 194, adj_off_epa: 0.2, adj_def_epa: -0.1, games: 13, off_pace: 68 };
beforeEach(() => { seen.length = 0; signals.length = 0; });

describe('retrieveCfbRatings', () => {
    test('a whole season: its rows, read by season with the model columns', async () => {
        respond = () => new Response(JSON.stringify({ data: [ROW] }), { status: 200 });
        const { retrieveCfbRatings } = await import('../src/resources/sdv');
        expect(await retrieveCfbRatings(2025)).toEqual([ROW]);
        const u = new URL(seen[0]);
        expect(u.pathname).toBe('/v1/cfb/ratings');
        expect(u.searchParams.get('season')).toBe('2025');
        expect(u.searchParams.get('select')).toBe('team_id,adj_off_epa,adj_def_epa,games,off_pace');
    });
    test('a season cut short (a next page): null, not a partial league', async () => {
        respond = () => new Response(JSON.stringify({ data: [ROW], next: 'cursor' }), { status: 200 });
        const { retrieveCfbRatings } = await import('../src/resources/sdv');
        expect(await retrieveCfbRatings(2024)).toBeNull();
    });
    test('a failed read: null', async () => {
        respond = () => new Response('boom', { status: 500 });
        const { retrieveCfbRatings } = await import('../src/resources/sdv');
        expect(await retrieveCfbRatings(2023)).toBeNull();
    });
});

// a stalled read is given up, so the page's own handling of a failed one runs
test('the ratings and the college conference list are read with a deadline', async () => {
    respond = () => new Response(JSON.stringify({ data: [] }), { status: 200 });
    const { retrieveCfbRatings, retrieveSeasonConferences } = await import('../src/resources/sdv');
    await retrieveCfbRatings(2022);
    await retrieveSeasonConferences(2022, 'cfb');
    expect(seen).toHaveLength(2);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
});
