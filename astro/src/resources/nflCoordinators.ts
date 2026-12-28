/** The Data API read behind /nfl/coordinators: the whole table (about 1,600 rows), so every view of the page shares one cached copy. */
import { coordinatorCheck } from './sdv/coachChecks';
import { withDeadline } from './footballBestGames';
import { leagueSource } from '../utils/league';
import { COORDINATOR_COLUMNS, COORDINATOR_LIMIT as LIMIT } from './sdv/footballChecks';
import type { CoordinatorRow } from '../utils/nflCoordinators';
import { publicationTTL } from './sdv/publication';
import { retrieveRowsFrom } from './sdv';

export async function retrieveCoordinators(): Promise<CoordinatorRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<CoordinatorRow>(leagueSource('nfl'), 'coordinator_seasons', { select: COORDINATOR_COLUMNS, limit: String(LIMIT) }, publicationTTL(24 * 60 * 60), true, 12_000, coordinatorCheck), 14_000, 'the coordinator_seasons read');
    if (!rows.length) throw new Error('coordinator_seasons answered without rows');
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`coordinator_seasons reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}
