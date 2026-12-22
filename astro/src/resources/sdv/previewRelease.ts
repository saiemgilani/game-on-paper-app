import { SDVRequestError, decodeTable, type TableCheck } from './response';

const tables = {
    'cfb-war': 'cfb.player_war',
    'nfl-breakdowns': 'nfl.adjusted_breakdowns',
    'nfl-phases': 'nfl.special_teams_phase',
    'mbb-ledger': 'mbb.team_adjustment_ledger',
    'wbb-ledger': 'wbb.team_adjustment_ledger',
} as const;

/**
 * A short bridge for five public season products awaiting their first SDV table.
 * The existing preview guard still owns the read. A missing row, bad projection,
 * rejected request or outage must retain the original reader's semantics.
 */
export async function previewRelease<T>(error: unknown, panel: keyof typeof tables, season: number,
    id: string | number, check: TableCheck): Promise<T[]> {
    if (!(error instanceof SDVRequestError) || error.status !== 404 ||
        !Number.isSafeInteger(season) || !/^[1-9]\d{0,9}$/.test(String(id))) throw error;
    let detail;
    try { detail = JSON.parse(error.message)?.detail; } catch { throw error; }
    if (detail !== 'unknown table ' + tables[panel]) throw error;
    const { requestProcessor } = await import('../python');
    const path = `preview-release/${panel}/${season}/${id}`;
    const body = JSON.parse(await requestProcessor(path, 900, '', 4500));
    try {
        return decodeTable<T>(body, path, table => table.panel === panel && table.count === table.data.length &&
            (panel === 'cfb-war' || table.data.length > 0) && table.next === null && check(table)).data;
    } catch {
        console.warn('Unavailable preview release', panel, season);
        throw error;
    }
}
