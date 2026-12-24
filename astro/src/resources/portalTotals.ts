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

const fields = PORTAL_COLUMNS.split(',');
const statuses = new Set(['entered', 'committed', 'withdrawn']);

// Protect the public projection even if a provider stops honoring select.
// Reject the whole read instead of silently changing the denominator.
function validEntry(row: PortalRow, season: number): boolean {
    if (!row || Object.keys(row).length !== fields.length
        || !fields.every(key => Object.hasOwn(row, key))
        || ![row.from_school, row.to_school].every(v => v === null || typeof v === 'string')
        || (row.position !== null && (typeof row.position !== 'string' || !/^[A-Za-z]{1,8}$/.test(row.position)))
        || !row.status_norm || !statuses.has(row.status_norm)) return false;
    const iso = row.entered_at;
    if (iso === null) return true;
    // A correction can be recorded the following spring. Bound the daily
    // chart without cutting those dates or accepting normalized Feb 30s.
    if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(iso)) return false;
    const date = iso.slice(0, 10);
    const day = Date.parse(date);
    return Math.abs(Number(date.slice(0, 4)) - season) <= 2 && Number.isFinite(Date.parse(iso))
        && Number.isFinite(day) && new Date(day).toISOString().startsWith(date);
}

export async function retrievePortalRows(season: number): Promise<PortalRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<PortalRow>(leagueSource('cfb'), 'portal_entries', {
        season: String(season), source: PORTAL_SOURCE.key, in_latest: 'true', select: PORTAL_COLUMNS, limit: String(LIMIT),
    }, ttlOf(60 * 60), true, 8000), 10_000, 'the portal read');
    // the API cuts a read at `limit` without saying so
    if (rows.length >= LIMIT) throw new Error(`portal_entries reached the ${LIMIT}-row limit: the read is truncated`);
    if (!rows.every(row => validEntry(row, season))) throw new Error('Unexpected portal projection');
    return rows;
}
