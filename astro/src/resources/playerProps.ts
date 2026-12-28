/**
 * The Data API read behind the game page's player props panel (BB-G44, behind 'bball-props'): sdv-db's
 * `{nba,wnba,mbb}.player_props` (BB-D33) for one ESPN game, a row per player and stat. Women's college has no props
 * upstream, so it is never read. The ESPN-keyed schema (`gamesSource`, `nba` not `nba_stats`). Strict: an outage is never a game with no lines.
 */
import { NFL_PROP_COLUMNS, PROP_VALUES, nflGameProps } from './sdv/footballChecks';
import { publicationTTL } from './sdv/publication';
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { leagueSource, type BasketballLeague } from '../utils/league';

export type PropStat = 'points' | 'rebounds' | 'assists' | 'threes' | 'pra';
/** The NFL table's stats (ACC-2026-0367: sdv-py's builder emits exactly these). */
export type NflPropStat = 'pass_yds' | 'pass_tds' | 'rush_yds' | 'receptions' | 'rec_yds';
/** Every stat a props panel shows, either sport's. */
export type AnyPropStat = PropStat | NflPropStat;
export interface PropRow {
    athlete_id: number | null; team_id: number | null; player_name: string; stat: PropStat | NflPropStat | string
    line: number | null; n_books: number | null; over_price: number | null; under_price: number | null; over_prob: number | null
}

/** The lines follow the nightly odds ingest. */
const TTL = 6 * 60 * 60;
/** Two rosters by five stats is ~130 rows; the cap keeps a bad filter from paging silently. */
const LIMIT = '300';
const SELECT = PROP_VALUES.join(',');

export async function retrievePlayerProps(league: BasketballLeague, season: number, espnGameId: string): Promise<PropRow[]> {
    const rows = await retrieveRowsFrom<PropRow>(BASKETBALL[league].gamesSource, 'player_props', { season: String(season), game_id: espnGameId, select: SELECT, limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= Number(LIMIT)) throw new Error(`player_props: ${rows.length} rows, at the ${LIMIT} cap`);
    return rows;
}

/**
 * The NFL game page's props panel (ACC-2026-0367, behind 'nfl-props'): sdv-db's `nfl.player_props` for one ESPN game, the
 * same columns as basketball's. Strict, as above; the game page drops the panel on any failure (the table is not loaded
 * yet, so today the read is a 404). Five stats by two rosters stays well under the cap. The same fail-fast timeout as
 * basketball's, so a stalled Data API drops the panel instead of holding the page.
 */
export async function retrieveNflPlayerProps(season: number, espnGameId: string): Promise<PropRow[]> {
    return retrieveRowsFrom<PropRow>(leagueSource('nfl'), 'player_props', {
        season: String(season), game_id: espnGameId, select: NFL_PROP_COLUMNS.join(','), limit: LIMIT,
    }, publicationTTL(TTL), true, NBA_READ_TIMEOUT_MS, nflGameProps(season, espnGameId, Number(LIMIT)));
}
