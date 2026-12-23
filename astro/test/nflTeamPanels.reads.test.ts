import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { NFL_RATING_WEEK_COLUMNS } from '../src/utils/ratingTrajectory';
import { PASS_PLAY_COLUMNS, passDirectionTable } from '../src/utils/passDirection';
import { nflverseTeamAbbr } from '../src/utils/teams';

// ACC-2026-0361's two NFL reads ('nfl-rating-trajectory', 'nfl-pass-direction'), the real resource code against a stubbed
// fetch that answers with real Data API bodies (fixtures/README.md: ratings-weekly-nfl-2025-KC.json,
// pass-plays-nfl-2025-12-{off,def}.json.gz).
const ratingsBody = readFileSync(new URL('./fixtures/ratings-weekly-nfl-2025-KC.json', import.meta.url), 'utf8');
const gz = (name: string) => gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString();
const passBody = (side: 'off' | 'def', ids = false) => gz(`pass-plays-nfl-2025-12-${ids ? 'ids-' : ''}${side}`);
// nfl/pbp's answer for one side; a test swaps it to fail that read
const target: { answer: (side: 'off' | 'def') => Response } = { answer: (side) => new Response(gz(`target-air-yards-nfl-2025-KC-${side}`), { status: 200 }) };
const seen: string[] = [];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        const u = new URL(String(url));
        // a team_summaries 200 with no data array (the Schedule panel's read): resources/sdv.ts treats it as a failed read
        if (u.pathname.endsWith('/team_summaries')) return new Response('{"detail":"no rows"}', { status: 200 });
        if (u.pathname.endsWith('/nfl/pbp')) return target.answer(u.searchParams.has('defteam') ? 'def' : 'off');
        const body = u.pathname.endsWith('/ratings_weekly') ? ratingsBody : passBody(u.searchParams.has('def_pos_team_id') ? 'def' : 'off', u.searchParams.get('select')?.endsWith(',id,nflverse_game_id'));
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

    test("'nfl-target-depth': two more reads, nfl/pbp by nflverse abbreviation, joined onto the same plays", async () => {
        const { retrieveTeamPassPlays } = await import('../src/resources/sdv');
        const plays = (await retrieveTeamPassPlays(2025, 12, 'nfl', true))!;
        expect(plays.targetAir).toBe(true);
        expect([passDirectionTable(plays.off).withAir, passDirectionTable(plays.def).withAir]).toEqual([581, 509]);
        const urls = seen.map((s) => new URL(s));
        const espn = urls.filter((u) => u.pathname === '/v1/nfl/espn_pbp'), nv = urls.filter((u) => u.pathname === '/v1/nfl/pbp');
        expect([urls.length, espn.length, nv.length]).toEqual([4, 2, 2]);
        expect(espn.every((u) => u.searchParams.get('select') === [...PASS_PLAY_COLUMNS, 'id', 'nflverse_game_id'].join(','))).toBe(true);
        expect(nv.map((u) => Object.fromEntries(u.searchParams)).toSorted((a, b) => (a.posteam ? 0 : 1) - (b.posteam ? 0 : 1))).toEqual([
            { season: '2025', posteam: 'KC', pass_attempt: '1', select: 'game_id,play_id,air_yards', limit: '3000' },
            { season: '2025', defteam: 'KC', pass_attempt: '1', select: 'game_id,play_id,air_yards', limit: '3000' },
        ]);
    });

    test("'nfl-target-depth': a failed, cut-short or unmatched air-yards read leaves today's plays, without targetAir", async () => {
        const { retrieveTeamPassPlays } = await import('../src/resources/sdv');
        const real = target.answer;
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            for (const answer of [
                () => new Response('upstream detail', { status: 500 }),
                (side: 'off' | 'def') => (side === 'def' ? new Response('no', { status: 500 }) : real(side)),
                (side: 'off' | 'def') => new Response(JSON.stringify({ ...JSON.parse(gz(`target-air-yards-nfl-2025-KC-${side}`)), next: '/v1/nfl/pbp?cursor=x' }), { status: 200 }),
                // the other side's plays: rows that match nothing
                (side: 'off' | 'def') => real(side === 'off' ? 'def' : 'off'),
            ]) {
                target.answer = answer;
                errors.mockClear();
                const plays = (await retrieveTeamPassPlays(2025, 12, 'nfl', true))!;
                expect(plays.targetAir).toBeUndefined();
                expect([plays.off.length, plays.def.length]).toEqual([584, 509]);
                expect(errors).toHaveBeenCalled();
                // the API's response body stays out of the logs
                expect(errors.mock.calls.flat().join(' ')).not.toContain('upstream detail');
            }
        } finally { target.answer = real; errors.mockRestore(); }
    });

    test("'nfl-target-depth': no nflverse rows yet is an answer, not a failure: null air yards, never ESPN's, and no error", async () => {
        const { retrieveTeamPassPlays } = await import('../src/resources/sdv');
        const real = target.answer;
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            target.answer = () => new Response('{"count":0,"next":null,"data":[]}', { status: 200 });
            const plays = (await retrieveTeamPassPlays(2025, 12, 'nfl', true))!;
            expect(plays.targetAir).toBe(true);
            expect([...plays.off, ...plays.def].every((p) => p.air_yards === null)).toBe(true);
            expect(errors).not.toHaveBeenCalled();
        } finally { target.answer = real; errors.mockRestore(); }
    });

    test("'nfl-target-depth' never reaches college, or a team nflverse does not have", async () => {
        const { retrieveTeamPassPlays } = await import('../src/resources/sdv');
        await retrieveTeamPassPlays(2025, 12, 'cfb', true);
        await retrieveTeamPassPlays(2025, 999, 'nfl', true);
        expect(seen.map((s) => new URL(s).pathname)).toEqual(['/v1/cfb/pbp', '/v1/cfb/pbp', '/v1/nfl/espn_pbp', '/v1/nfl/espn_pbp']);
        expect(seen.every((s) => new URL(s).searchParams.get('select') === PASS_PLAY_COLUMNS.join(','))).toBe(true);
    });
});
