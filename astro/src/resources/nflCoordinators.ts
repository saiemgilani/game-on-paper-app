/** The Data API read behind /nfl/coordinators: the whole table (about 1,600 rows), so every view of the page shares one cached copy. */
import { coordinatorCheck } from './sdv/coachChecks';
import { withDeadline } from './footballBestGames';
import { leagueSource } from '../utils/league';
import { COORDINATOR_COLUMNS, COORDINATOR_LIMIT as LIMIT } from './sdv/footballChecks';
import type { CoordinatorRow } from '../utils/nflCoordinators';
import { PUBLICATION_RETRY_SECONDS } from './sdv/publication';
import { retrieveRowsFrom } from './sdv';

// A vacant assignment still has a unit row, and shared assignments
// contribute only one side. Never infer a fixed number of franchises.
export function pairedUnits(rows: readonly CoordinatorRow[]): boolean {
    const sides = new Map<string, Set<CoordinatorRow['side']>>();
    for (const row of rows) {
        const key = row.season + '/' + row.team_id;
        if (!sides.has(key)) sides.set(key, new Set());
        sides.get(key)!.add(row.side);
    }
    return sides.size > 0 && [...sides.values()].every(pair => pair.has('offense') && pair.has('defense'));
}

export const coordinatorTTL = ({ data }: { data: CoordinatorRow[] }) =>
    pairedUnits(data) ? 24 * 60 * 60 : PUBLICATION_RETRY_SECONDS;

export async function retrieveCoordinators(): Promise<CoordinatorRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<CoordinatorRow>(leagueSource('nfl'), 'coordinator_seasons', { select: COORDINATOR_COLUMNS, limit: String(LIMIT) }, coordinatorTTL, true, 12_000, coordinatorCheck), 14_000, 'the coordinator_seasons read');
    if (!rows.length) throw new Error('coordinator_seasons answered without rows');
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`coordinator_seasons reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}
