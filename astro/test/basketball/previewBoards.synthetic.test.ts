import type { AstroGlobal } from 'astro';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareBoard } from '../../src/routes/basketball/bestGames';
import { prepareLeaderboards } from '../../src/routes/basketball/leaderboards';
import { retrieveConferenceRows } from '../../src/resources/nbaShots';
import { retrieveBoard, retrieveNcaaPlayerTeams, CLASS_CAP } from '../../src/resources/leaderboards';
import { bballCoachFlag, bballCoachGames, bballCoachSelect, bballCoachSourcing } from '../../src/utils/bballCoaches';
import type { BestGame } from '../../src/utils/bestGames';
import { isFeatureEnabled } from '../../src/utils/features';

// Keep conference membership entirely synthetic, beyond the historical rosters.
const season = 2041;
vi.mock('../../src/routes/basketball/season', () => ({
    resolveBasketballSeason: () => ({ season, current: season, seasons: [season] }),
}));
vi.mock('../../src/resources/nbaShots', () => ({ retrieveConferenceRows: vi.fn() }));
vi.mock('../../src/resources/leaderboards', async importOriginal => ({
    ...await importOriginal<typeof import('../../src/resources/leaderboards')>(),
    retrieveBoard: vi.fn(), retrieveNcaaPlayerTeams: vi.fn(),
}));
afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
});

function request(query: string, preview = true) {
    return {
        url: new URL('https://example.invalid/?' + query), locals: { preview },
        cache: { set: vi.fn() }, response: { headers: new Headers() },
    } as unknown as AstroGlobal;
}

const membership = (league: string) => {
    const ids = ['acc', 'big-12', 'big-east', 'big-ten', 'sec', 'test-valley', 'test-hills'];
    return {
        teams: ids.map((id, idx) => ({ team_id: String(90001 + idx), conference_id: league + ':' + id })),
        groups: ids.map(id => ({ group_id: league + ':' + id, short_name: id.toUpperCase() })),
    };
};

function game(index: number, home: string, away: string): BestGame {
    const team = (id: string) => ({ id, name: 'Team ' + id, abbr: id, score: null });
    return {
        gameId: String(index), home: team(home), away: team(away), date: new Date(Date.UTC(2041, 0, index + 1)).toISOString().slice(0, 10),
        postseason: false, note: null, gei: 98 - index, leadChanges: null, maxSwingPts: null, rank: null, n: null,
    };
}

describe.each(['mbb', 'wbb'] as const)('%s conference previews', league => {
    it('uses the full college crosswalk, including second team matches, without changing the ranking pool', async () => {
        const rows = [{ player_id: 'a' }, { player_id: 'b' }, { player_id: 'missing' }];
        vi.mocked(retrieveBoard).mockResolvedValue({ rows, names: new Map() });
        vi.mocked(retrieveConferenceRows).mockResolvedValue(membership(league));
        vi.mocked(retrieveNcaaPlayerTeams).mockResolvedValue(new Map([['a', [90001, 90006]], ['b', [90001]]]));
        const query = 'board=impact&conference=test-valley&qualified=all';
        const page = await prepareLeaderboards(request(query), league);
        expect(retrieveConferenceRows).toHaveBeenCalledWith(season, league);
        expect(retrieveNcaaPlayerTeams).toHaveBeenCalledWith(league, season);
        expect(retrieveBoard).toHaveBeenCalledWith(league, season, 'impact', expect.anything(), expect.anything(), expect.anything(), CLASS_CAP);
        expect(page.rows).toEqual([rows[0]]);
        expect(page.pool).toEqual(rows);
        expect(page.conference?.selected).toBe('test-valley');

        const hidden = await prepareLeaderboards(request('board=teams&conference=test-valley&qualified=all', false), league);
        expect(hidden.conference).toBeUndefined();
        expect(retrieveConferenceRows).toHaveBeenCalledTimes(1);
    });

    it('marks a failed conference filter and never caches the unfiltered fallback', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const rows = [{ team_id: 90006 }, { team_id: 90007 }];
        vi.mocked(retrieveBoard).mockResolvedValue({ rows, names: new Map() });
        vi.mocked(retrieveConferenceRows).mockRejectedValue(new Error('synthetic timeout'));
        const ctx = request('board=teams&conference=test-valley&qualified=all');
        const page = await prepareLeaderboards(ctx, league);
        expect(page.conferenceFailed).toBe(true);
        expect(page.conference).toBeUndefined();
        expect(page.rows).toHaveLength(2);
        expect(ctx.response.headers.get('Cache-Control')).toBe('no-store');
    });

    it('keeps a full team season while intersecting Power, individual conferences and inclusive dates', async () => {
        const games = Array.from({ length: 53 }, (_, i) => game(i, '90006', i % 2 ? '90007' : '90001'));
        games.push(game(53, '90002', '90003'));
        const load = async (query: string) => {
            const result = await prepareBoard(request(query), {
                league, first: season, current: season, load: async () => games,
                conferences: async () => membership(league), cache: { maxAge: 60, tags: [league] },
            });
            if ('unavailable' in result) throw new Error('Board unexpectedly unavailable');
            return result;
        };
        expect((await load('')).games).toEqual(games.slice(0, 50));
        expect((await load('team=90006')).games).toEqual(games.slice(0, 53));
        expect((await load('team=90006&conference=power')).games).toEqual(games.filter((_, i) => i % 2 === 0));
        expect((await load('conference=test-hills')).games).toEqual(games.filter((_, i) => i % 2 === 1 && i < 53));
        expect((await load('team=90006&conference=acc&from=2041-02-20&to=2041-02-22')).games).toEqual([games[50], games[52]]);
    });
});

it.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s distinguishes season credit from the career total', league => {
    const college = league === 'mbb' || league === 'wbb';
    const flag = bballCoachFlag(league);
    expect(flag).toBe(college ? 'bball-college-coaches' : 'bball-coaches');
    const source = bballCoachSourcing(league);
    expect(source.scope).toContain(college ? 'postseason included' : 'mid-season');
    expect(bballCoachSelect(false).split(',')).toContain('team_games');
    expect(bballCoachSelect(true).split(',')).not.toContain('team_games');
    expect(bballCoachGames({ games: 19, team_games: 32, pbp_games: 14 })).toBe('19 of 32');
    expect(bballCoachGames({ games: 112 })).toBe('112');
    for (const name of [flag, 'bball-best-games', 'bball-leaderboards-conference'] as const) {
        expect(isFeatureEnabled(name, { preview: false })).toBe(false);
        expect(isFeatureEnabled(name, { preview: true })).toBe(true);
        expect(isFeatureEnabled(name, { preview: true, flagOverrides: { [name]: false } })).toBe(false);
    }
});
