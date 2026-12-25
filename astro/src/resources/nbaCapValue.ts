/**
 * The Data API reads behind the cap sheet's value column ('nba-cap-value', ACC-2026-0474): the season's `player_war`, whole
 * (the league's total is the denominator, so a page cut short would raise everyone), and the ESPN to stats.nba.com ids. While
 * the season is young the last one's WAR is read too. All strict and bounded: the route shows the sheet without the column
 * when any of them fails.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { boardChecks } from './sdv/rowChecks';
import { BASKETBALL } from '../basketball/config';
import { leagueSource } from '../utils/league';
import { tooEarly, type CapIdPair, type CapValueReads, type WarRow } from '../utils/nbaCapValue';

/** Both tables move once a day. */
const TTL = 6 * 60 * 60;
/** A season's players: under 700. */
const PLAYER_LIMIT = 1500;

export async function retrieveCapValue(season: number): Promise<CapValueReads> {
    const read = async <T>(source: Parameters<typeof retrieveRowsFrom>[0], table: string, s: number, select: string, check?: Parameters<typeof retrieveRowsFrom>[6]) => {
        const rows = await retrieveRowsFrom<T>(source, table, { season: String(s), select, limit: String(PLAYER_LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS, check);
        if (rows.length >= PLAYER_LIMIT) throw new Error(`nba ${table} ${s} filled its ${PLAYER_LIMIT}-row limit`);
        return rows;
    };
    const warOf = (s: number) => read<WarRow>(leagueSource('nba'), 'player_war', s, 'player_id,war', boardChecks.players);
    const [war, ids] = await Promise.all([warOf(season), read<CapIdPair>(BASKETBALL.nba.gamesSource, 'player_crosswalk', season, 'espn_athlete_id,nba_player_id')]);
    return { war, ids, priorWar: tooEarly(war) ? await warOf(season - 1) : null };
}
