/** The Data API read behind /nfl/coordinators: the whole table (about 1,600 rows), so every view of the page shares one cached copy. */
import { coordinatorCheck } from './sdv/coachChecks';
import { withDeadline } from './footballBestGames';
import { leagueSource } from '../utils/league';
import { COORDINATOR_COLUMNS, COORDINATOR_LIMIT as LIMIT } from './sdv/footballChecks';
import type { CoordinatorRow } from '../utils/nflCoordinators';
import { PUBLICATION_RETRY_SECONDS } from './sdv/publication';
import { retrieveRowsFrom } from './sdv';

// A vacant assignment still has a unit row. For a shared assignment
// both sides may exist before all of the coordinator credits arrive.
// Two past units never add up to 1: nobody is named for week 9 of the 2022
// Colts offense or for the 2023 Bears defense after week 2. Their exact credit
// counts as complete. A rebuild that leaves another such gap adds it here.
const OPEN_WEEKS = new Map([['2022/11/offense', 16 / 17], ['2023/3/defense', 2 / 17]]);

export function pairedUnits(rows: readonly CoordinatorRow[]): boolean {
    const sides = new Map<string, Set<CoordinatorRow['side']>>();
    const shares = new Map<string, number | null>();
    for (const row of rows) {
        const key = row.season + '/' + row.team_id;
        if (!sides.has(key)) sides.set(key, new Set());
        sides.get(key)!.add(row.side);
        const unit = key + '/' + row.side;
        const prior = shares.get(unit);
        if (row.coach_name === null) {
            // A vacancy stands alone and carries no credit.
            if (prior !== undefined || row.share !== null || row.coach_id) return false;
            shares.set(unit, null);
        } else {
            if (prior === null || row.share === null || !row.coach_id) return false;
            shares.set(unit, (prior ?? 0) + row.share);
        }
    }
    return sides.size > 0 && [...sides.values()].every(pair => pair.has('offense') && pair.has('defense'))
        && [...shares].every(([unit, value]) => value === null || Math.abs((OPEN_WEEKS.get(unit) ?? 1) - value) < 1e-9);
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
