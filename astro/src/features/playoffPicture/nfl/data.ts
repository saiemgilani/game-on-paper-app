/**
 * The Data API reads behind /nfl/playoff-picture (GoP N15): sdv-db's NFL season snapshots (sdv_db.nfl_season), in the
 * `nfl` schema. `season_sims` and `season_standings` are daily `(season, as_of_date)` snapshots, one row per team, keyed
 * by the ESPN team id. Every probability, seed and rank is the producer's (sdv-py nfl_simulations, nflseedR's model, and
 * nfl_season_standings, the official tiebreakers); the page reads, orders and formats. Reads are strict, so an outage
 * (503) is never mistaken for an empty season.
 */
import { retrieveRowsFrom } from '../../../resources/sdv';
import { NBA_READ_TIMEOUT_MS as READ_TIMEOUT_MS } from '../../../resources/nbaGames';
import { leagueSource } from '../../../utils/league';
import type { Snapshot } from '../../../utils/bracketology';
import type { NflSimRow, NflStandingRow, NflSnapshot } from './types';
import { snapshotTTL } from '../snapshotTTL';

export type { NflSimRow, NflStandingRow, NflSnapshot } from './types';

// every read is bounded: a stalled Data API fetch rejects, and the page answers its 503
const read = <T>(table: string, q: Record<string, string>) =>
    retrieveRowsFrom<T>(leagueSource('nfl'), table, q, snapshotTTL, true, READ_TIMEOUT_MS);
/** One season-day is 32 rows; the cap keeps a bad filter from paging silently. */
const LIMIT = '100';

/** The latest snapshot day of `season`, or of any season when it is omitted; null when there is none. */
export async function retrieveLatestNflSnapshot(season?: number): Promise<Snapshot | null> {
    const rows = await read<Snapshot>('season_sims', {
        ...(season != null ? { season: String(season) } : {}), order: '-as_of_date', limit: '1', select: 'season,as_of_date',
    });
    return rows[0] ? { season: Number(rows[0].season), as_of_date: String(rows[0].as_of_date) } : null;
}

/** The sims and standings on one snapshot day. */
export async function retrieveNflSnapshot({ season, as_of_date }: Snapshot): Promise<NflSnapshot> {
    const day = { season: String(season), as_of_date, limit: LIMIT };
    const [sims, standings] = await Promise.all([
        read<NflSimRow>('season_sims', day),
        read<NflStandingRow>('season_standings', day),
    ]);
    return { sims, standings };
}
