import type { Row, TableCheck } from './sdv/response';

const nullableNumber = (v: unknown) => v === null || Number.isFinite(v);

/** Both feeds are one row per game. Reject a partial or ambiguous population
 * before caching it as a season, even when the returned page is below our cap. */
export function basketballSeasonCheck(season: number, cap: number, table: 'game_lines' | 'game_excitement'): TableCheck {
    const valid = (row: Row) => table === 'game_lines'
        ? nullableNumber(row.spread_home_open) && nullableNumber(row.spread_home_close)
        : row.completed === true && nullableNumber(row.gei);
    return ({ count, next, data }) => {
        if (count !== data.length || next !== null || data.length >= cap) return false;
        const seen = new Set<string>();
        for (const row of data) {
            const id = row.game_id;
            if (typeof id !== 'string' && typeof id !== 'number') return false;
            const key = String(id);
            if (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(Number(key)) || seen.has(key)
                || row.season !== season || !valid(row)) return false;
            seen.add(key);
        }
        return true;
    };
}
