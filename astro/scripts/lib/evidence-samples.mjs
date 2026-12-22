// These results go to public evidence. Keep only the query, status and
// missing column names. Do not copy the API response or any player values.
export async function checkSample(api, sample, getJson) {
    const { read, season, filter, metrics } = sample;
    const where = { season, ...filter };
    const query = new URLSearchParams({ ...where, select: [...Object.keys(where), ...metrics].join(','), limit: '1' });
    const result = await getJson(`${api}${read}?${query}`);
    const info = { read: `${read}?${new URLSearchParams(where)}`, http: result.status };
    const fail = reason => ({ ...info, status: 'fail', reason });
    if (result.status === 400 && /unknown select column/i.test(result.body?.detail ?? '')) {
        return fail('HTTP 400: sample columns are not selectable in the served schema');
    }
    if (result.status !== 200) return fail(`HTTP ${result.status}`);
    const row = Array.isArray(result.body?.data) && result.body.data[0];
    if (!row) return fail('no sample row');
    if (Object.entries(where).some(([key, value]) => String(row[key]) !== String(value))) return fail('sample identity mismatch');
    const invalid = metrics.filter(name => !Number.isFinite(row[name]));
    if (invalid.length) return fail(`missing or invalid sample metrics: ${invalid.join(', ')}`);
    return { ...info, status: 'pass', reason: 'sample row and metrics verified' };
}
