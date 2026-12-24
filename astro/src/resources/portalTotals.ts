/**
 * The Data API read behind the Transfer Portal totals page (ACC-2026-0483, 'cfb-portal-totals'): one season of
 * `cfb.portal_entries` from one provider, five columns of it. No column that names or rates a player is asked for, so none
 * can reach the free page. Strict and timed: an outage is told apart from a season with no entries.
 */
import { leagueSource } from '../utils/league';
import { PORTAL_SOURCE, type PortalRow } from '../utils/portalTotals';
import { withDeadline } from './footballBestGames';
import { ttlOf } from './form';
import { retrieveRowsFrom } from './sdv';

export const PORTAL_COLUMNS = 'position,from_school,to_school,status_norm,entered_at';
/** Well above any season. */
const LIMIT = 20_000;

export async function retrievePortalRows(season: number): Promise<PortalRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<PortalRow>(leagueSource('cfb'), 'portal_entries', {
        season: String(season), source: PORTAL_SOURCE.key, in_latest: 'true', select: PORTAL_COLUMNS, limit: String(LIMIT),
    }, ttlOf(60 * 60), true, 8000), 10_000, 'the portal read');
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`portal_entries reached the ${LIMIT}-row limit: the read is truncated`);
    return rows;
}
