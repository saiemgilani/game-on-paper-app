import { URLSearchParams } from 'node:url';
import { LEAGUES, leagueSource, type League } from '../../utils/league';
import type { Row } from './response';
import { readTable } from './transport';

export interface SDVQaRow {
    game_id: number | string
    season: number
    source: string | null
    processing_version: string | null
    n_errors: number
    n_warnings: number
    ok: boolean
    failed_rule_ids?: string[] | null
}

function isQaRow(row: Row, season: number): boolean {
    const rules = row.failed_rule_ids;
    return row.season === season && typeof row.ok === 'boolean'
        && (typeof row.game_id === 'string' || typeof row.game_id === 'number') && /^\d+$/.test(String(row.game_id))
        && (row.source === null || typeof row.source === 'string')
        && (row.processing_version === null || typeof row.processing_version === 'string')
        && Number.isInteger(row.n_errors) && Number.isInteger(row.n_warnings)
        && (rules == null || (Array.isArray(rules) && rules.every(id => typeof id === 'string')));
}

export interface SDVQaSeason { rows: SDVQaRow[], ok: boolean }

/** Only a successful empty read indicates an unpublished season. A 404 can mean an unknown table. */
export async function retrieveQaSeason(season: number, league: League = 'cfb'): Promise<SDVQaSeason> {
    if (!LEAGUES[league].sdvEnabled) return { rows: [], ok: true };
    const result = await readTable<SDVQaRow>('qa', {
        source: leagueSource(league), query: new URLSearchParams({ season: String(season) }), cacheTTL: 3600,
        checkTable: ({ data }) => data.every(row => isQaRow(row, season)),
    });
    if (result.kind === 'rows' || result.kind === 'empty') return { rows: result.body.data, ok: true };
    return { rows: [], ok: false };
}
