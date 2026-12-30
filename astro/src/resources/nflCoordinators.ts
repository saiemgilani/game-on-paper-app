/** The Data API read behind /nfl/coordinators: the whole table (about 1,600 rows), so every view of the page shares one cached copy. */
import { coordinatorCheck } from './sdv/coachChecks';
import { withDeadline } from './footballBestGames';
import { leagueSource } from '../utils/league';
import { COORDINATOR_COLUMNS, COORDINATOR_LIMIT as LIMIT } from './sdv/footballChecks';
import { completeUnitCredit, type CoordinatorRow } from '../utils/nflCoordinators';
import { PUBLICATION_RETRY_SECONDS } from './sdv/publication';
import { retrieveRowsFrom } from './sdv';

// A vacant assignment still has a unit row. For a shared assignment
// both sides may exist before all of the coordinator credits arrive.
export function pairedUnits(rows: readonly CoordinatorRow[]): boolean {
    const sides = new Map<string, Set<CoordinatorRow['side']>>();
    const shares = new Map<string, CoordinatorRow[]>();
    const teams = new Map<string, number>();
    const codes = new Map<string, string>();
    for (const row of rows) {
        const key = row.season + '/' + row.team_id;
        if (codes.has(key) && codes.get(key) !== row.team) return false;
        const code = row.season + '/' + row.team.trim().toUpperCase();
        if (teams.has(code) && teams.get(code) !== row.team_id) return false;
        teams.set(code, row.team_id);
        codes.set(key, row.team);
        if (!sides.has(key)) sides.set(key, new Set());
        sides.get(key)!.add(row.side);
        const unit = key + '/' + row.side;
        if (!shares.has(unit)) shares.set(unit, []);
        shares.get(unit)!.push(row);
    }
    // An adjacent season can be missing. If both exist, a stale prior rank
    // or change warrants a short retry. All three ratings round to five places.
    for (const row of rows) {
        const prior = shares.get([row.season - 1, row.team_id, row.side].join('/'))?.[0];
        if (!prior) continue;
        if (row.last_rank !== null && row.last_rank !== prior.rank) return false;
        if (row.change !== null && Math.abs(row.rating - prior.rating - row.change) > 0.000015) return false;
    }
    return sides.size > 0 && [...sides.values()].every(pair => pair.has('offense') && pair.has('defense'))
        && [...shares].every(([unit, value]) => completeUnitCredit(unit, value));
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
