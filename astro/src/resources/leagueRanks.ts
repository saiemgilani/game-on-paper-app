/** Every regular season of one player's league totals and their ranks ('bball-player-ranks', ACC-2026-0530). Strict. */
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';
import { leagueSource, type BasketballLeague } from '../utils/league';
import { RANK_COLUMNS, type RankRow } from '../utils/leagueRanks';

export const retrieveLeagueRanks = (league: BasketballLeague, personId: number): Promise<RankRow[]> =>
    retrieveRowsFrom<RankRow>(leagueSource(league), 'player_stats_base', { player_id: String(personId), season_type: 'Regular Season', select: RANK_COLUMNS.join(','), limit: '100' }, 6 * 60 * 60, true, NBA_READ_TIMEOUT_MS);
