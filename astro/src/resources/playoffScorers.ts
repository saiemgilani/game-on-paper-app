/**
 * The NBA reads behind the playoff scorers board ('bball-playoff-scorers', ACC-2026-0475): each player's box totals in each series
 * (`nba.playoff_series_players`, ESPN ids, 2002 on), what every team allowed in the regular season (`nba_stats.team_season_rates`,
 * stats ids) and the season's ESPN to stats player ids for the links. Strict: a read cut at its cap is a failed read.
 */
import { BASKETBALL } from '../basketball/config';
import { leagueSource, type SdvSource } from '../utils/league';
import type { DefenseRow, SeriesLine } from '../utils/playoffScorers';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';

const TTL = 6 * 60 * 60;
const LINE_SELECT = 'season,series_id,team_id,athlete_id,athlete_display_name,games,min,pts,fga,fta,ast,tov';

async function read<T>(source: SdvSource, table: string, query: Record<string, string>, limit: number): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(source, table, { ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= limit) throw new Error(`${table} reached the ${limit}-row cap: the read is truncated`);
    return rows;
}

/** One postseason's lines (about 400), or with no season every one since 2002 (about 9,300 by 2026). */
export const retrieveSeriesLines = (season?: number): Promise<SeriesLine[]> =>
    read(BASKETBALL.nba.gamesSource, 'playoff_series_players', { ...(season ? { season: String(season) } : {}), select: LINE_SELECT }, season ? 2000 : 50000);

/** What each team allowed: a row a team and season. */
export const retrieveDefenses = (season?: number): Promise<DefenseRow[]> =>
    read(leagueSource('nba'), 'team_season_rates', { ...(season ? { season: String(season) } : {}), split: 'all', select: 'season,team_id,opp_pts,opp_pts_pg,opp_efg_pct_n,opp_ft_rate' }, season ? 100 : 5000);

export interface PlayerIdRow { espn_athlete_id: number | string | null; nba_player_id: number | string | null }
export const retrievePlayerIds = (season: number): Promise<PlayerIdRow[]> =>
    read(BASKETBALL.nba.gamesSource, 'player_crosswalk', { season: String(season), select: 'espn_athlete_id,nba_player_id' }, 2000);
