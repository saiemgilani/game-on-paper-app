/**
 * The Data API reads behind the shot charts' filters (ACC-2026-0531, 'bball-shot-views'): every team's published ranks
 * (`team_strength`, sdv-py's adjusted ratings; 1 is best), the opponent in each of a team's games (`shot_player_games`), and
 * the garbage-time possessions of a team's season (`{nba,wnba}_stats.possessions`, the producer's `is_garbage_time`).
 * College's shot rows carry no period or clock, so its shots cannot be placed on a possession and it has no garbage-time
 * read. Strict and bounded like the game page's: the filters are decorative, so a slow upstream costs the menu, not the page.
 */
import { isNcaaDashboards } from '../basketball/dashboards';
import type { GarbageWindow } from '../nba/shotViews';
import { leagueSource, type BasketballLeague } from '../utils/league';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { regularOnly, SUBJECT_TTL } from './nbaShots';
import { retrieveRowsFrom } from './sdv';

/** The season products move once a day: the season pages' window. */
const SEASON_TTL = 6 * 60 * 60;

/** A read cut at its cap would drop teams, games or possessions behind a 200: a failed read, never a short one. */
async function read<T>(league: BasketballLeague, table: string, query: Record<string, string>, limit: number, ttl: number): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(leagueSource(league), table, { ...query, limit: String(limit) }, ttl, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= limit) throw new Error(`${table} reached the ${limit}-row cap: the read is truncated`);
    return rows;
}

export interface TeamRanksRow { team_id: number | string; adj_net_rtg_rank: number | null; adj_off_rtg_rank: number | null; adj_def_rtg_rank: number | null }

/** Every team of the season (about 365 in Division I), keyed as the shots' opponents are: stats ids for the pros, ESPN's in college. */
export const retrieveRankRows = (league: BasketballLeague, season: number): Promise<TeamRanksRow[]> =>
    read(league, 'team_strength', { season: String(season), select: 'team_id,adj_net_rtg_rank,adj_off_rtg_rank,adj_def_rtg_rank' }, 1000, SEASON_TTL);

export interface TeamOpponentRow { game_id: string; opponent_id: number | string | null }

/** The team's games and opponents, a row per player who shot in each (about 800 an NBA season). */
export const retrieveTeamOpponents = (league: BasketballLeague, season: number, teamId: number): Promise<TeamOpponentRow[]> =>
    read(league, 'shot_player_games', { season: String(season), team_id: String(teamId), select: 'game_id,opponent_id' }, 5000, SUBJECT_TTL);

/** The regular-season possessions in garbage time the team had the ball for (or defended); [] in college, which has no shot clock to match. */
export async function retrieveGarbageWindows(league: BasketballLeague, season: number, teamId: number, side: 'offense' | 'defense' = 'offense'): Promise<GarbageWindow[]> {
    if (isNcaaDashboards(league)) return [];
    return read(league, 'possessions', {
        season: String(season), [`${side}_team_id`]: String(teamId), is_garbage_time: 'true', ...regularOnly(league),
        select: 'game_id,period,start_seconds_remaining,end_seconds_remaining',
    }, 5000, SUBJECT_TTL);
}
