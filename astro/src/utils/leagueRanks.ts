/**
 * The leaderboards a player has been on ('bball-player-ranks', ACC-2026-0530): every season's place in the league's counting stats, from the ranks the
 * league's own season totals carry (`player_stats_base`, 1 = the most; level players share the better place). College's ('bball-college-ranks') are
 * sdv-db's `player_season_total_ranks`, with a second place in the conference.
 */
import type { BasketballLeague } from './league';

export const RANK_STATS = [
    { key: 'pts', label: 'PTS', name: 'points' }, { key: 'reb', label: 'REB', name: 'rebounds' }, { key: 'oreb', label: 'OREB', name: 'offensive rebounds' },
    { key: 'ast', label: 'AST', name: 'assists' }, { key: 'stl', label: 'STL', name: 'steals' }, { key: 'blk', label: 'BLK', name: 'blocks' },
    { key: 'fgm', label: 'FGM', name: 'field goals' }, { key: 'fg3_m', label: '3PM', name: 'threes' }, { key: 'ftm', label: 'FTM', name: 'free throws' },
    { key: 'min', label: 'MIN', name: 'minutes' }, { key: 'dd2', label: 'DD', name: 'double-doubles' }, { key: 'td3', label: 'TD', name: 'triple-doubles' },
] as const;
export type RankStat = (typeof RANK_STATS)[number];
export type RankRow = { season: number; conference_id?: string | null } & Record<string, number | string | null | undefined>;
export const RANK_COLUMNS = ['season', ...RANK_STATS.flatMap((s) => [s.key, `${s.key}_rank`])];
/** How deep a board goes: the WNBA has about a third of the NBA's players. */
export const boardDepth = (league: BasketballLeague): number => (league === 'nba' ? 20 : 10);

/** College: places in Division I, about 5,000 players, and in the conference, about 150. */
export const COLLEGE_DEPTH = 50, CONFERENCE_DEPTH = 5;
export const COLLEGE_RANK_COLUMNS = ['season', 'conference_id', ...RANK_STATS.flatMap((s) => [s.key, `${s.key}_rank`, `${s.key}_conf_rank`])];
/** The first season sdv-db ranks. */
export const COLLEGE_RANKS_FROM = { mbb: 2005, wbb: 2017 } as const;
export interface CollegeRanks { nation: LeagueRanks | null; conference: LeagueRanks | null }

export interface RankCell { rank: number; value: number }
export interface LeagueRanks { depth: number; /** only the stats with a place in some season */ stats: RankStat[]; /** newest first, only the seasons with a place */ seasons: { season: number; cells: (RankCell | null)[] }[]; places: number; firsts: number }

/** Null: never on a board. None of something is no place, however few have any. */
export function leagueRanks(rows: readonly RankRow[], depth: number, column: 'rank' | 'conf_rank' = 'rank'): LeagueRanks | null {
    const cell = (r: RankRow, s: RankStat): RankCell | null => {
        const rank = r[`${s.key}_${column}`], value = r[s.key];
        return rank != null && value != null && Number(value) > 0 && Number(rank) <= depth ? { rank: Number(rank), value: Number(value) } : null;
    };
    const stats = RANK_STATS.filter((s) => rows.some((r) => cell(r, s)));
    if (!stats.length) return null;
    const seasons = rows.map((r) => ({ season: Number(r.season), cells: stats.map((s) => cell(r, s)) })).filter((r) => r.cells.some(Boolean)).sort((a, b) => b.season - a.season);
    const all = seasons.flatMap((s) => s.cells).filter((c) => c !== null);
    return { depth, stats, seasons, places: all.length, firsts: all.filter((c) => c.rank === 1).length };
}

/** Null: on neither board in any season. The independents are no conference: a season there has only a national place. */
export function collegeRanks(rows: readonly RankRow[]): CollegeRanks | null {
    const nation = leagueRanks(rows, COLLEGE_DEPTH), conference = leagueRanks(rows.filter((r) => !r.conference_id?.endsWith(':independents')), CONFERENCE_DEPTH, 'conf_rank');
    return nation || conference ? { nation, conference } : null;
}
