/**
 * The Data API reads behind the Roster Make-up board ('cfb-roster-board') and team compare's roster rows ('team-compare'): one
 * season of cfb.team_talent, cfb.returning_production and cfb.team_portal, about 320 rows each. Strict and timed.
 */
import { leagueSource } from '../utils/league';
import { ROSTER_PORTAL_FIRST_SEASON, rosterTeams, type PortalRow, type ReturningRow, type RosterTeam, type TalentRow } from '../utils/rosterBoard';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom } from './sdv';

const LIMIT = 2000;
async function read<T>(table: string, season: number, select: string): Promise<T[]> {
    const rows = await withDeadline(retrieveRowsFrom<T>(leagueSource('cfb'), table, { season: String(season), select, limit: String(LIMIT) },
        24 * 60 * 60, true, 8000), 10_000, `the ${table} read`);
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`${table} reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}

/**
 * Null when the season has no rows in any of the tables yet. The API answers a table it does not have as it does an empty one, so
 * one table without rows beside another with them is an outage, not a blank column.
 */
export async function retrieveRosterTeams(season: number): Promise<RosterTeam[] | null> {
    const [talent, returning, portal] = await Promise.all([
        read<TalentRow>('team_talent', season, 'team_id,talent_composite,blue_chip_ratio'),
        read<ReturningRow>('returning_production', season, 'team_id,off_returning,def_returning,overall_returning'),
        season >= ROSTER_PORTAL_FIRST_SEASON ? read<PortalRow>('team_portal', season, 'team_id,transfers_in_n,transfers_out_n,portal_share') : [],
    ]);
    const tables = [talent, returning, ...(season >= ROSTER_PORTAL_FIRST_SEASON ? [portal] : [])];
    if (tables.every((t) => t.length === 0)) return null;
    if (tables.some((t) => t.length === 0)) throw new Error(`a ${season} roster table answered without rows`);
    return rosterTeams(season, talent, returning, portal);
}
