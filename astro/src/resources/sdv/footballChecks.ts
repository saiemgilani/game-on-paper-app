import type { TableCheck } from './response';

function positiveId(id: unknown): boolean {
    return (typeof id === 'number' || typeof id === 'string') && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
}

/** Missing rows are legitimate for unranked teams and players. Multiple rows are not. */
export function seasonRow(season: number, key: 'team_id' | 'player_id', id: string | number, columns: string[]): TableCheck {
    return ({ data, count, next }) => next == null && (count == null || count === data.length) &&
        data.length <= 1 && data.every(row => row.season === season && positiveId(row[key]) && String(row[key]) === String(id) &&
            columns.every(k => Object.hasOwn(row, k) && (k === key || row[k] === null || Number.isFinite(row[k]))));
}

export const PROP_VALUES = ['athlete_id', 'team_id', 'player_name', 'stat', 'line', 'n_books', 'over_price', 'under_price', 'over_prob'];
export const NFL_PROP_COLUMNS = ['season', 'game_id', ...PROP_VALUES];

export function nflGameProps(season: number, game: string, limit: number): TableCheck {
    return ({ data, count, next }) => next == null && (count == null || count === data.length) && data.length < limit &&
        data.every(row => row.season === season && positiveId(row.game_id) && String(row.game_id) === game &&
            NFL_PROP_COLUMNS.every(k => Object.hasOwn(row, k)) && typeof row.stat === 'string' &&
            (row.line === null || Number.isFinite(row.line)) &&
            (row.athlete_id === null || (Number.isSafeInteger(row.athlete_id) && Number(row.athlete_id) > 0)));
}

/** Check both representations during the Luck projection rollout. A tied rank can be fractional.
 * The 2004 release legitimately omits both the rate and rank for zero opportunities. */
export function luckBoard(season: number, columns: string[], metrics: string[], teams?: Set<string>): TableCheck {
    return ({ data, count, next }) => next === null && count === data.length && data.length < 150 &&
        (!teams || data.length === teams.size) && new Set(data.map(row => String(row.team_id))).size === data.length &&
        data.every(row => row.season === season && positiveId(row.team_id) && (!teams || teams.has(String(row.team_id))) &&
            columns.every(k => Object.hasOwn(row, k)) && metrics.every(k => {
                const rate = row[k], rank = row[k + '_rank'];
                return rate === null ? rank === null
                    : typeof rate === 'number' && rate >= 0 && rate <= 1 && typeof rank === 'number' && rank >= 1 && rank <= data.length;
            }));
}
