// These results go to public evidence. Keep only the query, status and
// missing column names. Do not copy the API response or any player values.
export async function checkSample(api, sample, getJson) {
    const { read, season, filter, metrics } = sample;
    const where = { season, ...filter };
    // Match the panel's projection (nullable columns must still exist).
    // The NFL props reader accepts multiple players per game and rejects a capped result.
    const columns = sample.columns ?? [...Object.keys(where), ...metrics];
    const props = read === 'nfl/player_props';
    const query = new URLSearchParams({ ...where, select: columns.join(','), limit: props ? '300' : '1' });
    const result = await getJson(`${api}${read}?${query}`);
    const info = { read: `${read}?${new URLSearchParams(where)}`, http: result.status };
    const fail = reason => ({ ...info, status: 'fail', reason });
    if (result.status === 400 && /unknown select column/i.test(result.body?.detail ?? '')) {
        return fail('HTTP 400: sample columns are not selectable in the served schema');
    }
    if (result.status !== 200) return fail(`HTTP ${result.status}`);
    const rows = result.body?.data;
    if (!Array.isArray(rows) || !rows.length) return fail('no sample row');
    if (props && rows.length >= 300) return fail('props result reached the panel limit');
    if (rows.some(row => !row || Object.entries(where).some(([key, value]) => String(row[key]) !== String(value)))) {
        return fail('sample identity mismatch');
    }
    if (rows.some(row => columns.some(key => !Object.hasOwn(row, key)))) return fail('missing sample columns');
    if (!rows.some(row => metrics.every(name => Number.isFinite(row[name])))) {
        return fail(`no row with valid sample metrics: ${metrics.join(', ')}`);
    }
    if (read === 'cfb/team_summaries' && metrics.some(k => k.startsWith('luck_') && (rows[0][k] < 0 || rows[0][k] > 1))) {
        return fail('luck percentage outside the expected 0 to 1 range');
    }
    return { ...info, status: 'pass', reason: 'sample row and metrics verified' };
}
