import { wholeLedger } from '../../src/utils/collegeLedger.mjs';
import { numericTeamFields, validPropFields } from '../../src/resources/sdv/footballFields.mjs';

// These results go to public evidence. Keep only the query, status and
// missing column names. Do not copy the API response or any player values.
export async function checkSample(api, sample, getJson) {
    const { read, season, filter, metrics } = sample;
    const where = { season, ...filter };
    // Match the panel's projection (nullable columns must still exist).
    // The NFL props reader accepts multiple players per game and rejects a capped result.
    const columns = sample.columns ?? [...Object.keys(where), ...metrics];
    const ledger = read === 'mbb/team_adjustment_ledger' || read === 'wbb/team_adjustment_ledger';
    const props = read === 'nfl/player_props';
    const query = new URLSearchParams({ ...where, select: columns.join(','), limit: props ? '300' : ledger ? '60' : '2' });
    const result = await getJson(`${api}${read}?${query}`);
    const info = { read: `${read}?${new URLSearchParams(where)}`, http: result.status };
    const fail = reason => ({ ...info, status: 'fail', reason });
    if (result.status === 400 && /unknown select column/i.test(result.body?.detail ?? '')) {
        return fail('HTTP 400: sample columns are not selectable in the served schema');
    }
    if (result.status !== 200) return fail(`HTTP ${result.status}`);
    const rows = result.body?.data;
    if (!Array.isArray(rows) || !rows.length) return fail('no sample row');
    if (result.body.next != null || (result.body.count != null && result.body.count !== rows.length)) return fail('incomplete sample response');
    if (ledger && (result.body.next !== null || result.body.count !== rows.length || !wholeLedger(rows, season, filter.team_id))) {
        return fail('incomplete or inconsistent college schedule ledger');
    }
    if (!props && !ledger && rows.length !== 1) return fail('duplicate sample identity');
    if (props && rows.length >= 300) return fail('props result reached the panel limit');
    if (rows.some(row => !row || row.season !== season || Object.entries(filter).some(([key, value]) =>
        row[key] !== value && row[key] !== String(value)))) {
        return fail('sample identity mismatch');
    }
    if (rows.some(row => columns.some(key => !Object.hasOwn(row, key)))) return fail('missing sample columns');
    if (read === 'cfb/game_story_summary') {
        const row = rows[0];
        const partial = sample.storyPeriods < 4;
        if (row.n_periods !== sample.storyPeriods || row.pbp_partial !== partial || row.periods_agree !== !partial) {
            return fail('story periods or partial marker disagree with the historical replay');
        }
    }
    if (props && !rows.every(validPropFields)) return fail('invalid player props row');
    if ((read === 'nfl/adjusted_breakdowns' || read === 'nfl/special_teams_phase') &&
        !rows.every(row => numericTeamFields(row, columns))) return fail('invalid team projection');
    const supported = ['pass_yds', 'pass_tds', 'rush_yds', 'receptions', 'rec_yds'];
    if (!rows.some(row => metrics.every(name => Number.isFinite(row[name])) && (!props || supported.includes(row.stat)))) {
        return fail(`no row with valid sample metrics: ${metrics.join(', ')}`);
    }
    if (read === 'cfb/team_summaries' && metrics.some(k => k.startsWith('luck_') && (rows[0][k] < 0 || rows[0][k] > 1))) {
        return fail('luck percentage outside the expected 0 to 1 range');
    }
    if (read === 'cfb/team_summaries' && metrics.some(k => !Number.isFinite(rows[0][k + '_rank']) || rows[0][k + '_rank'] < 1)) {
        return fail('missing or invalid rank for a sampled rate');
    }
    return { ...info, status: 'pass', reason: 'sample row and metrics verified' };
}

// The college Luck board's release samples. 'cfb-luck' is public, so it has no evidence entry; check-football-contracts.mjs
// still checks its data. The board asks for the rank beside each rate: a partial projection cannot certify it.
// 2004 has six teams with no opponent fumble or field goal on record (their cells read "-").
const luckMetrics = ['luck_fumble_rec_pct_off', 'luck_fumble_rec_pct_def', 'luck_opp_fg_pct_def'];
const luckColumns = ['pos_team', 'team_id', 'season', 'conference', 'division', 'fbs_class', ...luckMetrics, ...luckMetrics.map(k => k + '_rank')];
export const LUCK_SAMPLES = [2025, 2004].map(season =>
    ({ read: 'cfb/team_summaries', season, filter: { team_id: 333 }, columns: luckColumns, metrics: luckMetrics }));

// Exercise both seasons on demand. Keep multi-megabyte full-row reads out of the nightly evidence job.
// The frozen parquet extracts pin the roster and board values, including tied ranks and missing denominators.
export async function compareLuckBoards(api, sample, oracle, getJson) {
    const { season, read, metrics } = sample;
    const columns = [...sample.columns, ...metrics.flatMap(k => [k + '_n', k + '_conf_pct']),
        'fumbles_off', 'fumbles_forced_def', 'opp_fg_att_def'];
    const url = `${api}${read}?season=${season}&limit=150`;
    const projected = await getJson(url + '&select=' + columns.join(','));
    const full = await getJson(url);
    function board({ status, body }) {
        const rows = body?.data;
        if (status !== 200 || !Array.isArray(rows) || rows.length !== oracle.length || body.next !== null ||
            body.count !== rows.length || !rows.every(r => r && r.season === season && columns.every(c => Object.hasOwn(r, c)))) return null;
        return new Map(rows.map(row => [String(row.team_id), row]));
    }
    const a = board(projected), b = board(full);
    const sameValue = (x, y) => x === y || (typeof x === 'number' && typeof y === 'number' && Math.abs(x - y) <= 1e-12);
    const matches = table => table?.size === oracle.length && oracle.every(row => {
        const current = table.get(String(row.team_id));
        return current && sample.columns.every(k => sameValue(current[k], row[k]));
    });
    const fullMatches = matches(b), projectedMatches = matches(a);
    const matched = fullMatches && projectedMatches &&
        oracle.every(({ team_id }) => columns.every(k => sameValue(a.get(String(team_id))[k], b.get(String(team_id))[k])));
    return { expectedTeams: oracle.length, projectionHttp: projected.status, fullHttp: full.status, fullMatches, projectedMatches, matched };
}
