import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NFL_RATING_WEEK_COLUMNS } from '../src/utils/ratingTrajectory';
import { PASS_PLAY_COLUMNS } from '../src/utils/passDirection';
import { nflverseTeamAbbr } from '../src/utils/teams';

// ACC-2026-0361's two NFL reads ('nfl-rating-trajectory', 'nfl-pass-direction'), the real resource code against a stubbed
// fetch that answers with real Data API bodies (fixtures/README.md: ratings-weekly-nfl-2025-KC.json,
// pass-plays-nfl-2025-12-{off,def}.json.gz).
const ratingsBody = readFileSync(new URL('./fixtures/ratings-weekly-nfl-2025-KC.json', import.meta.url), 'utf8');
const passBody = (side: 'off' | 'def') => gunzipSync(readFileSync(new URL(`./fixtures/pass-plays-nfl-2025-12-${side}.json.gz`, import.meta.url))).toString();
const seen: string[] = [];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        const u = new URL(String(url));
        // a team_summaries 200 with no data array (the Schedule panel's read): resources/sdv.ts treats it as a failed read
        if (u.pathname.endsWith('/team_summaries')) return new Response('{"detail":"no rows"}', { status: 200 });
        const body = u.pathname.endsWith('/ratings_weekly') ? ratingsBody : passBody(u.searchParams.has('def_pos_team_id') ? 'def' : 'off');
        return new Response(body, { status: 200 });
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});

beforeEach(() => { seen.length = 0; });

describe('retrieveTeamSummaries', () => {
    test('a 200 that carries no data array is a failed read ([]), not undefined rows a caller would filter', async () => {
        const { retrieveTeamSummaries } = await import('../src/resources/sdv');
        expect(await retrieveTeamSummaries({ season: 2026, league: 'nfl', columns: ['net_adj_epa'], withGames: true })).toEqual([]);
    });
});

describe('nflverseTeamAbbr', () => {
    test("an ESPN id to the nfl-data key: the same letters but for the Rams and Washington", async () => {
        expect(['12', 26, '14', 28, 13, 24].map(nflverseTeamAbbr)).toEqual(['KC', 'SEA', 'LA', 'WAS', 'LV', 'LAC']);
        // every ESPN NFL id lands on the 32 keys nfl/ratings_weekly uses (its team_id values, read 2026-12-12)
        const ids = ((await import('../src/static/nfl_teams.json')).default as { teams: { team_id: number }[] }).teams.map((t) => t.team_id);
        expect(ids.map(nflverseTeamAbbr).sort()).toEqual(['ARI', 'ATL', 'BAL', 'BUF', 'CAR', 'CHI', 'CIN', 'CLE', 'DAL', 'DEN', 'DET', 'GB', 'HOU', 'IND', 'JAX', 'KC', 'LA', 'LAC', 'LV', 'MIA', 'MIN', 'NE', 'NO', 'NYG', 'NYJ', 'PHI', 'PIT', 'SEA', 'SF', 'TB', 'TEN', 'WAS']);
        expect(nflverseTeamAbbr('999')).toBeNull();
        expect(nflverseTeamAbbr(null)).toBeNull();
    });
});

describe("retrieveTeamRatingsWeekly('nfl')", () => {
    test('one read of nfl/ratings_weekly by abbreviation, as_of_week turned into the week the games are through', async () => {
        const { retrieveTeamRatingsWeekly } = await import('../src/resources/sdv');
        const rows = (await retrieveTeamRatingsWeekly(2025, 12, 'nfl'))!;
        expect(seen).toHaveLength(1);
        const u = new URL(seen[0]);
        expect(u.origin + u.pathname).toBe('https://data.sportsdataverse.org/v1/nfl/ratings_weekly');
        expect([u.searchParams.get('season'), u.searchParams.get('team_id')]).toEqual(['2025', 'KC']);
        expect(u.searchParams.get('select')?.split(',')).toEqual(NFL_RATING_WEEK_COLUMNS);
        // as_of_week 2-22 in the file: after weeks 1-21, one game after week 1, 17 from week 18 on (no playoffs)
        expect(rows.map((r) => r.through_week)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
        expect(rows[0]).toMatchObject({ through_week: 1, games: 1, net_rank: 26 });
        expect(rows.at(-1)).toMatchObject({ through_week: 21, games: 17, net_rank: 19 });
        expect(rows.every((r) => !('as_of_week' in r))).toBe(true);
    });

    test("the Rams read as LA; an id the index does not hold reads nothing and draws nothing; basketball stays null", async () => {
        const { retrieveTeamRatingsWeekly } = await import('../src/resources/sdv');
        await retrieveTeamRatingsWeekly(2025, 14, 'nfl');
        expect(new URL(seen[0]).searchParams.get('team_id')).toBe('LA');
        seen.length = 0;
        expect(await retrieveTeamRatingsWeekly(2025, 999, 'nfl')).toEqual([]);
        expect(await retrieveTeamRatingsWeekly(2025, 12, 'nba')).toBeNull();
        expect(seen).toEqual([]);
    });
});

describe("retrieveTeamPassPlays('nfl')", () => {
    test('both sides from nfl/espn_pbp (ESPN team ids), the panel columns only', async () => {
        const { retrieveTeamPassPlays } = await import('../src/resources/sdv');
        const plays = (await retrieveTeamPassPlays(2025, 12, 'nfl'))!;
        expect([plays.off.length, plays.def.length]).toEqual([584, 509]);
        const urls = seen.map((s) => new URL(s));
        expect(urls.map((u) => u.origin + u.pathname)).toEqual(Array(2).fill('https://data.sportsdataverse.org/v1/nfl/espn_pbp'));
        expect(urls.map((u) => u.searchParams.get('pos_team_id') ?? `def ${u.searchParams.get('def_pos_team_id')}`).toSorted()).toEqual(['12', 'def 12']);
        expect(urls.every((u) => u.searchParams.get('pass_attempt') === 'true' && u.searchParams.get('select') === PASS_PLAY_COLUMNS.join(','))).toBe(true);
        // espn_pbp holds the 2026 preseason (103 of Kansas City's 547 attempts on 2026-12-22); the panel says regular season and postseason
        expect(urls.map((u) => u.searchParams.get('season_type__gte'))).toEqual(['2', '2']);
    });
});
