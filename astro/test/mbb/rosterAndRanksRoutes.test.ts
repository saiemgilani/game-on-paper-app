// The team and player loaders with 'bball-roster-moves' and 'bball-college-ranks' (ACC-2026-0525, 0530): off they read nothing,
// on they read one table each, no row draws nothing, and a failed read keeps the page out of the cache.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { bballOnly } from '../helpers/flags';
import { TEX, conferences, leagueContext, p26, player2026Games, player2026Seasons, player2026Shots, scheduleTeams, seasonPlayers, texShots } from './dashboardFixtures';

const fixture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`../fixtures/${name}`, import.meta.url))).toString());
const MOVES = fixture('roster-moves.json.gz').duke2026, RANKS = fixture('college-ranks.json.gz').edey;
const reads: [{ schema?: string }, string, Record<string, string>][] = [];
let answer: (table: string) => unknown[] = () => [];

vi.mock('../../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/sdv')>()),
    retrieveRowsFrom: async (source: { schema?: string }, table: string, params: Record<string, string>) => { reads.push([source, table, params]); return answer(table); },
    retrieveRows: async (schema: string, table: string, params: Record<string, string>) => { reads.push([{ schema }, table, params]); return answer(table).filter((r: any) => table !== 'situational_team' || r.family === params.family); },
}));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => seasonPlayers(2026),
    retrieveLeagueContextRows: async () => leagueContext(2026),
    retrieveTeamShots: async () => texShots(2026),
    retrievePlayerShots: async () => player2026Shots(),
    retrievePlayerGameRows: async () => player2026Games(),
    retrievePlayerSeasons: async () => [...new Set(player2026Seasons().map((r) => Number(r.season)))].sort((a, b) => a - b),
    retrieveCoverageRows: async () => [],
    retrieveConferenceRows: async () => ({ teams: conferences(2026), groups: [] }),
    retrieveScheduleTeamRows: async () => scheduleTeams(2026),
}));

const load = async (page: 'team' | 'player', flags: Record<string, boolean>) => {
    const id = String(page === 'team' ? TEX : p26().person_id), set = vi.fn();
    const Astro = { params: { id }, url: new URL(`https://gameonpaper.com/mbb/${page === 'team' ? 'team' : 'players'}/${id}?season=2026`), locals: { preview: true, flagOverrides: flags }, cache: { set }, response: { headers: new Headers() } } as any;
    const r: any = page === 'team'
        ? await (await import('../../src/routes/basketball/team')).prepareBasketballTeam(Astro, 'mbb')
        : await (await import('../../src/routes/basketball/player')).prepareBasketballPlayer(Astro, 'mbb');
    return { r, id, cached: set.mock.calls.length > 0 && set.mock.calls.at(-1)![0] !== false };
};
beforeEach(() => { reads.length = 0; answer = () => []; });

describe.each([
    { page: 'team', flag: 'bball-roster-moves', table: 'roster_moves', key: 'moves', rows: MOVES, none: undefined },
    { page: 'player', flag: 'bball-college-ranks', table: 'player_season_total_ranks', key: 'collegePlaces', rows: RANKS, none: 'none' },
] as const)('$flag', ({ page, flag, table, key, rows, none }) => {
    const mine = () => reads.filter(([, t]) => t === table);
    test('off: no read and nothing on the page', async () => {
        answer = () => rows;
        const { r } = await load(page, bballOnly());
        expect(mine()).toEqual([]);
        expect(key in r).toBe(false);
    });
    test('on: one read, for this page and no other', async () => {
        answer = (t) => (t === table ? rows : []);
        const { r, id, cached } = await load(page, bballOnly(flag));
        expect(mine()).toHaveLength(1);
        expect(mine()[0]).toEqual([expect.objectContaining({ schema: 'mbb' }), table, expect.objectContaining(page === 'team' ? { season: '2026', team_id: id } : { athlete_id: id })]);
        expect(r[key]).toBeTypeOf('object');
        expect(cached).toBe(true);
    });
    test('no rows: no section, and the page is still cached', async () => {
        const { r, cached } = await load(page, bballOnly(flag));
        expect(r[key]).toBe(none);
        expect(cached).toBe(true);
    });
    test('a failed read: the rest of the page, uncached', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        answer = (t) => { if (t === table) throw new Error('503'); return []; };
        const { r, cached } = await load(page, bballOnly(flag));
        expect(r[key]).toBeNull();
        expect(cached).toBe(false);
    });
});

// ACC-2026-0505: college keeps a quick foul drawn in transition, so its free throw rate shows there; the pros' does not
test("'bball-possession-breakdown': the college rates, transition's free throws with them", async () => {
    const splits = fixture('situations-league-2026.json.gz');
    answer = (t) => (t === 'situational_team' ? splits.mbb.map((r: unknown[]) => Object.fromEntries(splits.columns.map((c: string, i: number) => [c, r[i]]))) : []);
    const { r } = await load('team', bballOnly('bball-possession-breakdown'));
    expect(reads.filter(([, t]) => t === 'situational_team').map(([s, , q]) => [s.schema, q.family])).toEqual([['mbb', 'all'], ['mbb', 'play_type'], ['mbb', 'chance']]);
    const transition = r.breakdown.lines.find((l: any) => l.key === 'transition').rates.offense;
    expect(transition.ft.value).toBeGreaterThan(0.2);
    expect(transition.tov).toEqual({ value: null, rank: null });
});

// ACC-2026-0724: both ride on tables the page may already read, so what changes is the schedule's columns and one team_strength read
describe("'bball-neutral-results' and 'bball-most-needed'", () => {
    const texas = fixture('team-insights-mbb-2026.json.gz');
    const games = (t: string) => (t === 'schedule' ? texas.schedule : t === 'game_team_rates' ? texas.gameRates : t === 'team_strength' ? texas.strength : []);
    const selects = () => reads.filter(([, t]) => t === 'schedule').map(([, , q]) => q.select.includes('attendance'));
    test('off: the schedule reads are the season block\'s own, and nothing is on the page', async () => {
        answer = games;
        const { r } = await load('team', bballOnly('bball-team-season'));
        expect(selects()).toEqual([false, false]);
        expect('neutralCourt' in r || 'mostNeeded' in r).toBe(false);
        reads.length = 0;
        const alone = await load('team', bballOnly('bball-neutral-results')); // it needs the block's games
        expect('neutralCourt' in alone.r).toBe(false);
        expect(reads).toEqual([]);
    });
    test('neutral court: the same two schedule reads with attendance, no other', async () => {
        answer = games;
        const { r, cached } = await load('team', bballOnly('bball-team-season', 'bball-neutral-results'));
        expect(selects()).toEqual([true, true]);
        expect(r.neutralCourt.lines.at(-1)).toMatchObject({ key: 'all' });
        expect(r.neutralCourt.decided).toHaveLength(1);
        expect(cached).toBe(true);
        answer = () => [];
        expect((await load('team', bballOnly('bball-team-season', 'bball-neutral-results'))).r.neutralCourt).toBe('none');
    });
    test('neutral court: a failed schedule read says so, uncached', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        answer = (t) => { if (t === 'schedule') throw new Error('503'); return games(t); };
        const { r, cached } = await load('team', bballOnly('bball-team-season', 'bball-neutral-results'));
        expect(r.neutralCourt).toBeNull();
        expect(cached).toBe(false);
    });
    test('most needed: the weekly file, and one read for the ranks; when it fails the players stay, uncached', async () => {
        answer = games;
        const { resetNeeded } = await import('../../src/resources/mostNeeded'), { savedNeeded } = await import('../../src/utils/mostNeeded');
        const weekly = structuredClone(await savedNeeded()), weeklyRead = vi.fn(async () => Response.json(weekly));
        weekly.seasons[2026].through = '2099-01-01';
        vi.stubGlobal('fetch', weeklyRead);
        resetNeeded();
        const { r, cached } = await load('team', bballOnly('bball-most-needed'));
        expect(reads.map(([, t]) => t)).toEqual(['team_strength']);
        expect(r.mostNeeded.players[0].name).toBe('Dailyn Swain');
        expect(r.mostNeeded.through).toBe('2099-01-01');
        expect(weeklyRead).toHaveBeenCalledTimes(1);
        expect(r.mostNeeded.ranks.without).toHaveLength(r.mostNeeded.players.length);
        expect(cached).toBe(true);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        answer = () => { throw new Error('503'); };
        const failed = await load('team', bballOnly('bball-most-needed'));
        expect(failed.r.mostNeeded.players).toEqual(r.mostNeeded.players);
        expect(failed.r.mostNeeded.ranks).toBeNull();
        expect(failed.cached).toBe(false);
        vi.unstubAllGlobals();
        resetNeeded();
    });
});
