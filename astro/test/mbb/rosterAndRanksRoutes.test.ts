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
