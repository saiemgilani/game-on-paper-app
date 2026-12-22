import { beforeEach, describe, expect, test, vi } from 'vitest';
import { PASS_PLAY_COLUMNS } from '../src/utils/passDirection';

// The 'team-pass-direction' read: one team-season of pbp pass attempts per side (pos_team_id, def_pos_team_id), the
// panel's columns only, and null (never one side, never a cut-short page) on any failure. Every request goes through the
// mocked wrappedFetch.
const seen: string[] = [];
let respond: (url: URL) => Response;
const ok = (url: URL) => new Response(JSON.stringify({ data: [{ side: url.searchParams.has('pos_team_id') ? 'off' : 'def' }], next: null }), { status: 200 });

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        return respond(new URL(String(url)));
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = {
        get: async () => null,
        getWithMetadata: async () => ({ value: null, metadata: null }),
        put: async () => {},
        delete: async () => {},
    };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});

beforeEach(() => {
    seen.length = 0;
    respond = ok;
});

describe('retrieveTeamPassPlays', () => {
    test('two team-season URLs, one per side, with the panel columns and pass attempts only', async () => {
        const { retrieveTeamPassPlays } = await import('../src/resources/sdv');
        expect(await retrieveTeamPassPlays(2026, 333, 'cfb')).toEqual({ off: [{ side: 'off' }], def: [{ side: 'def' }] });
        expect(seen).toHaveLength(2);
        const urls = seen.map((s) => new URL(s));
        for (const u of urls) {
            expect(u.origin + u.pathname).toBe('https://data.sportsdataverse.org/v1/cfb/pbp');
            expect(u.searchParams.get('season')).toBe('2026');
            expect(u.searchParams.get('pass_attempt')).toBe('true');
            // spelled out, not PASS_PLAY_COLUMNS: dropping a column the panel reads fails here
            expect(u.searchParams.get('select')?.split(',').sort()).toEqual(['EPA', 'EPA_success', 'air_yards', 'completion', 'game_id', 'pass_depth', 'pass_direction', 'sack']);
            expect(u.searchParams.get('select')?.split(',')).toEqual(PASS_PLAY_COLUMNS);
        }
        expect(urls.map((u) => [u.searchParams.get('pos_team_id'), u.searchParams.get('def_pos_team_id')]).sort())
            .toEqual([[null, '333'], ['333', null]]);
    });

    test('one side failing, a body without a data array or a full page is null; a league with no play-by-play read (the NBA) makes none', async () => {
        const { retrieveTeamPassPlays, TEAM_PASS_PLAYS_LIMIT } = await import('../src/resources/sdv');
        respond = (u) => (u.searchParams.has('def_pos_team_id') ? new Response('oops', { status: 500 }) : ok(u));
        expect(await retrieveTeamPassPlays(2025, 61, 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ error: 'no table' }), { status: 200 });
        expect(await retrieveTeamPassPlays(2024, 61, 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ data: Array.from({ length: TEAM_PASS_PLAYS_LIMIT }, () => ({})), next: null }), { status: 200 });
        expect(await retrieveTeamPassPlays(2023, 61, 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ data: [{}], next: 'offset=1' }), { status: 200 });
        expect(await retrieveTeamPassPlays(2022, 61, 'cfb')).toBeNull();
        seen.length = 0;
        expect(await retrieveTeamPassPlays(2025, 14, 'nba')).toBeNull();
        expect(seen).toEqual([]);
    });
});

// 'player-pass-direction': one passer's season, keyed on passer_player_id (his ESPN id in both leagues' tables)
describe('retrievePlayerPassPlays', () => {
    test('one URL per league, by passer_player_id, never a team key', async () => {
        const { retrievePlayerPassPlays } = await import('../src/resources/sdv');
        respond = () => new Response(JSON.stringify({ data: [{ game_id: 1 }], next: null }), { status: 200 });
        expect(await retrievePlayerPassPlays(2026, '5141629', 'cfb')).toEqual([{ game_id: 1 }]);
        expect(await retrievePlayerPassPlays(2025, '3139477', 'nfl')).toEqual([{ game_id: 1 }]);
        // only this test's reads: an earlier test's background revalidation can land in `seen` late
        const urls = seen.map((s) => new URL(s)).filter((u) => u.searchParams.has('passer_player_id'));
        expect(urls.map((u) => u.origin + u.pathname)).toEqual(['https://data.sportsdataverse.org/v1/cfb/pbp', 'https://data.sportsdataverse.org/v1/nfl/espn_pbp']);
        expect(urls.map((u) => u.searchParams.get('passer_player_id'))).toEqual(['5141629', '3139477']);
        for (const u of urls) {
            expect(u.searchParams.has('pos_team_id') || u.searchParams.has('def_pos_team_id')).toBe(false);
            expect(u.searchParams.get('pass_attempt')).toBe('true');
            expect(u.searchParams.get('select')?.split(',')).toEqual(PASS_PLAY_COLUMNS);
        }
        // the NFL's table carries the preseason of the season under way, college's has none
        expect(urls.map((u) => u.searchParams.get('season_type__gte'))).toEqual([null, '2']);
    });

    test('a failure, a body without a data array or a cut-short page is null; the NBA makes no read', async () => {
        const { retrievePlayerPassPlays, TEAM_PASS_PLAYS_LIMIT } = await import('../src/resources/sdv');
        respond = () => new Response('oops', { status: 500 });
        expect(await retrievePlayerPassPlays(2025, '61', 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ error: 'no table' }), { status: 200 });
        expect(await retrievePlayerPassPlays(2024, '61', 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ data: Array.from({ length: TEAM_PASS_PLAYS_LIMIT }, () => ({})), next: null }), { status: 200 });
        expect(await retrievePlayerPassPlays(2023, '61', 'cfb')).toBeNull();
        respond = () => new Response(JSON.stringify({ data: [{}], next: 'offset=1' }), { status: 200 });
        expect(await retrievePlayerPassPlays(2022, '61', 'nfl')).toBeNull();
        seen.length = 0;
        expect(await retrievePlayerPassPlays(2025, '14', 'nba')).toBeNull();
        expect(seen).toEqual([]);
    });
});
