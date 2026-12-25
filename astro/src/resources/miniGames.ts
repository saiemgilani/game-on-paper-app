/** The Data API reads behind the daily mini games ('bball-mini-games', ACC-2026-0542). All strict. */
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';
import { leagueSource } from '../utils/league';
import { gamesFloor, type BioRow, type PlayLeague, type SeasonRow } from '../utils/miniGames';

/** Finished seasons don't change; a table answering with no rows is being loaded, so that answer is kept a minute. */
const ttl = (body: { data: unknown[] }) => (body.data.length ? 24 * 60 * 60 : 60);
/** Every NBA player-season of 20 games since 1996-97 is about 11,500 rows, 350 more a year. */
const LIMIT = 30000;

export async function retrievePlaySeasons(league: PlayLeague, through: number): Promise<SeasonRow[]> {
    const rows = await retrieveRowsFrom<SeasonRow>(leagueSource(league), 'player_stats_base', { season_type: 'Regular Season', season__lte: String(through), gp__gte: String(gamesFloor(league)), select: 'season,player_id,player_name,team_id,gp,min,pts,reb,ast,stl,blk,fg3_m', limit: String(LIMIT) }, ttl, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= LIMIT) throw new Error(`${league} player_stats_base filled its ${LIMIT}-row limit`);
    return rows;
}
export const retrievePlayBios = (league: PlayLeague, season: number): Promise<BioRow[]> =>
    retrieveRowsFrom<BioRow>(leagueSource(league), 'player_bio', { season: String(season), season_type: 'Regular Season', select: 'player_id,player_height_inches,draft_year', limit: '1500' }, ttl, true, NBA_READ_TIMEOUT_MS);
