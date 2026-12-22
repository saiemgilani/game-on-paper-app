// The browser-facing Data API readers and the Node evidence checks must
// agree about a response even when one of the ancillary columns is bad.

/** @param {Record<string, unknown>} row @param {string[]} columns */
export function numericTeamFields(row, columns) {
    return columns.every(k => Object.hasOwn(row, k) && (k === 'team_id' || row[k] === null || Number.isFinite(row[k])));
}

/** @param {Record<string, unknown>} row */
export function validPropFields(row) {
    const id = value => value === null || (Number.isSafeInteger(value) && value > 0);
    return id(row.athlete_id) && id(row.team_id)
        && typeof row.player_name === 'string' && typeof row.stat === 'string'
        && [row.line, row.over_price, row.under_price].every(v => v === null || Number.isFinite(v))
        && (row.n_books === null || (Number.isSafeInteger(row.n_books) && Number(row.n_books) >= 0))
        && (row.over_prob === null || (typeof row.over_prob === 'number' && row.over_prob >= 0 && row.over_prob <= 1));
}
