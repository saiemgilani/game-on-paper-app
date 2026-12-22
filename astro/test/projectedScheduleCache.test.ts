import { beforeEach, describe, expect, test, vi } from 'vitest';
import { PROJ_RETRY_TTL_S, SEASON_PAGE_TTL_S, projectionTtl } from '../src/utils/projectedSchedule';

// 'cfb-projected-schedule' (on): a public team-season page caches for the route's 3 days ('season'), except that a page
// projecting a game is cached only until a few hours after the next kickoff (a played game must not keep its projection),
// and a render whose season ratings are missing (a failed read, or the preseason) is retried after an hour, not no-store.
vi.setConfig({ testTimeout: 60_000 });

const HOUR = 60 * 60 * 1000;
const state: { events: unknown[]; seasonRows: unknown[]; fail: string | null } = { events: [], seasonRows: [], fail: null };
// each of the page's other reads answers null on a failure (its retrieve* never rejects); state.fail names the one that fails
const read = <T>(name: string, value: T) => (state.fail === name ? null : value);
const game = (o: Record<string, unknown>) => ({
    season: 2026, season_type: 'regular', start_time_tbd: false, conference_game: true, venue_id: 1, venue: 'Stadium', neutral_site: false,
    home_conference: 'SEC', home_division: 'fbs', away_conference: 'SEC', away_division: 'fbs', home_post_win_prob: '', away_post_win_prob: '', ...o,
});
const FINAL = game({ game_id: 401, week: 1, start_date: '2026-09-05T19:00:00.000Z', completed: true, home_id: 2, home_team: 'Auburn', home_points: 17, away_id: 61, away_team: 'Georgia', away_points: 35 });
const upcoming = (startMs: number) => game({ game_id: 402, week: 14, start_date: new Date(startMs).toISOString(), completed: false, home_id: 61, home_team: 'Georgia', home_points: null, away_id: 251, away_team: 'Texas', away_points: null });
const row = (team_id: number, net: number, rank: number, season = 2026) => ({ pos_team: '', team_id, season, conference: 'SEC', division: 'fbs', fbs_class: 'fbs', net_adj_epa: net, net_adj_epa_rank: rank });
const RATED = [row(61, 0.2, 3), row(2, 0.05, 40), row(251, 0.15, 8)];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (req: { team_id?: number }) => (req.team_id ? [row(61, 0.2, 3)] : state.seasonRows),
    retrieveTeamSeasonInformation: async () => ({ team: null, events: state.events, record: '1-0', confRecord: '1-0', ...(state.fail === 'schedule' ? { scheduleFailed: true } : {}) }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveSeasonOpponentSplits: async () => [
        { game_id: 401, team_id: 61, opponent_id: 2, season_type: 2, week: 1, is_home: true, points_for: 35, points_against: 17, plays: 70, epa_per_play: 0.2, success_rate: 0.5 },
        { game_id: 401, team_id: 2, opponent_id: 61, season_type: 2, week: 1, is_home: false, points_for: 17, points_against: 35, plays: 60, epa_per_play: 0, success_rate: 0.4 },
    ],
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => read('ledger', []),
    retrieveTeamPassPlays: async () => read('pass plays', { off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => read('breakdowns', []),
    retrieveTeamSpecialTeamsPhase: async () => read('special teams', []),
    retrieveTeamRatingsWeekly: async () => read('weekly ratings', []),
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Georgia', name: 'Bulldogs', abbreviation: 'UGA', color: 'ba0c2f', alternateColor: '000000' }),
}));

/** The public page's cache calls (the route config's 3 days applies when there are none). */
async function cacheCalls(flagOn = true, headers = new Headers()): Promise<unknown[]> {
    const calls: unknown[] = [];
    const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
    await loadSeasonTeam({
        params: { year: '2026', id: '61' }, url: new URL('https://gameonpaper.com/year/2026/team/61'),
        locals: (flagOn ? {} : { flagOverrides: { 'cfb-projected-schedule': false } }) as any,
        cache: { set: (v: unknown) => calls.push(v) }, response: { headers },
    } as any, 'cfb');
    return calls;
}

describe('the public team-season page with a projected game', () => {
    beforeEach(() => { state.events = [FINAL]; state.seasonRows = RATED; state.fail = null; });

    // Astro's cache.set({ maxAge }) after a set(false) turns the cache back on (and emits CDN-Cache-Control, which
    // Cloudflare honours over the no-store), so a failed read's render must end on set(false) with no maxAge after it
    test.each(['schedule', 'ledger', 'pass plays', 'breakdowns', 'special teams', 'weekly ratings'])(
        'a failed %s read stays uncached, whatever the projection', async (name) => {
            for (const events of [[FINAL, upcoming(Date.now() + 48 * HOUR)], [FINAL, upcoming(Date.now() + 30 * 24 * HOUR)]]) {
                for (const seasonRows of [RATED, [row(61, 0.2, 3, 2025)]]) {
                    state.events = events; state.seasonRows = seasonRows; state.fail = name;
                    const headers = new Headers();
                    const calls = await cacheCalls(true, headers);
                    expect(calls).toEqual([false]);
                    expect(headers.get('Cache-Control')).toBe('no-store');
                }
            }
        });

    test('a failed schedule read has no Schedule panel; the same page with the read back has it', async () => {
        const panel = async () => {
            const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
            const r = await loadSeasonTeam({
                params: { year: '2026', id: '61' }, url: new URL('https://gameonpaper.com/year/2026/team/61'),
                locals: {} as any, cache: { set: () => {} }, response: { headers: new Headers() },
            } as any, 'cfb');
            return 'projSchedule' in r ? r.projSchedule : undefined;
        };
        state.fail = 'schedule';
        expect(await panel()).toBeNull();
        state.fail = null;
        expect(await panel()).toMatchObject({ wins: 1, losses: 0 });
    });

    test('caches until 4 hours after the next kickoff, tagged season', async () => {
        const kickoff = Date.now() + 48 * HOUR;
        state.events = [FINAL, upcoming(kickoff)];
        const calls = await cacheCalls();
        expect(calls).toHaveLength(1);
        const c = calls[0] as { maxAge: number; tags: string[] };
        expect(c.tags).toEqual(['season']);
        expect(c.maxAge).toBeGreaterThan(52 * 3600 - 120);
        expect(c.maxAge).toBeLessThanOrEqual(52 * 3600);
    });

    test('a kickoff beyond 3 days keeps the route\'s 3 days', async () => {
        state.events = [FINAL, upcoming(Date.now() + 30 * 24 * HOUR)];
        expect(await cacheCalls()).toEqual([{ maxAge: SEASON_PAGE_TTL_S, tags: ['season'] }]);
    });

    test('no game left to play: the route config applies (no call)', async () => {
        expect(await cacheCalls()).toEqual([]);
    });

    test('no ratings for the season (a failed read or the preseason): an hour, not no-store', async () => {
        state.events = [FINAL, upcoming(Date.now() + 48 * HOUR)];
        state.seasonRows = [row(61, 0.2, 3, 2025)];
        expect(await cacheCalls()).toEqual([{ maxAge: PROJ_RETRY_TTL_S, tags: ['season'] }]);
    });

    test('flag overridden off: no call, the page is the route default', async () => {
        state.events = [FINAL, upcoming(Date.now() + 48 * HOUR)];
        expect(await cacheCalls(false)).toEqual([]);
    });
});

describe('projectionTtl', () => {
    const now = Date.parse('2026-12-01T12:00:00Z');
    test('the next kickoff plus 4 hours, in seconds', () => {
        expect(projectionTtl([{ start: '2026-12-03T12:00:00Z' }, { start: '2026-12-02T12:00:00Z' }], now)).toBe(28 * 3600);
    });
    test('a kickoff already past re-renders every 15 minutes', () => {
        expect(projectionTtl([{ start: '2026-12-01T06:00:00Z' }], now)).toBe(15 * 60);
    });
    test('never past the route\'s 3 days, and unparseable starts fall back to it', () => {
        expect(projectionTtl([{ start: '2027-01-01T00:00:00Z' }], now)).toBe(SEASON_PAGE_TTL_S);
        expect(projectionTtl([{ start: 'TBD' }], now)).toBe(SEASON_PAGE_TTL_S);
    });
});
