import type { Row, TableCheck } from './response';

export const isId = (id: unknown): boolean =>
    typeof id === 'number' ? Number.isSafeInteger(id) && id > 0 : typeof id === 'string'
        && /^[0-9]+$/.test(id) && Number.isSafeInteger(Number(id)) && Number(id) > 0;

export function isDay(day: unknown): day is string {
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
    const time = Date.parse(day);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day;
}

export const rowsWhere = (valid: (row: Row) => boolean): TableCheck =>
    ({ data }) => data.every(valid);

// Boards can be capped or paginated. Validate the keys used to join and rank
// this page without assuming an entire league was returned.
export const boardChecks = {
    players: rowsWhere(row => isId(row.player_id)),
    shots: rowsWhere(row => isId(row.person_id) && isId(row.team_id)),
    teams: rowsWhere(row => isId(row.team_id)),
    lineups: (size: number) => rowsWhere(row => isId(row.team_id) && typeof row.lineup_id === 'string' && row.lineup_id.trim().length > 0 && row.n_players === size),
    latest: rowsWhere(row => isDay(row.as_of)),
    current: (day: string): TableCheck => ({ data }) => isDay(day)
        && data.every(row => isId(row.player_id) && row.as_of === day)
        && new Set(data.map(row => Number(row.player_id))).size === data.length,
};
