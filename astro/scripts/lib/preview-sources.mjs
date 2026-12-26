// Read-only preview checks. Use the same public query and columns as the pages.
// A server that ignores round can return a convincing 200 with all 87 rows.
import { LOCATION_COLUMNS } from '../../src/utils/travel.ts';

const games = 'nba/game_finder?unit=player&season_from=2025&season_to=2025&pts__gte=30&season_type=3&order=-pts&limit=100';
const finals = new Set(['401766126/4593803/40', '401766122/4278073/38', '401766125/4278073/35',
    '401766123/4278073/34', '401766126/4278073/31']);

function finderKeys(response) {
    const { data, count } = response?.body ?? {};
    if (response?.status !== 200 || !Array.isArray(data) || data.length !== count) return null;
    const keys = new Set();
    for (const row of data) {
        if (row?.season !== 2025 || row.season_type !== 3 || !Number.isInteger(row.pts) || row.pts < 30
            || ![row.game_id, row.athlete_id].every(id => Number.isSafeInteger(id) && id > 0)) return null;
        keys.add([row.game_id, row.athlete_id, row.pts].join('/'));
    }
    return keys.size === count ? keys : null;
}

function roundState(all, filtered) {
    const control = finderKeys(all);
    if (!control || control.size <= finals.size || ![...finals].every(key => control.has(key))) return 'unavailable';
    if (filtered?.status === 400 && filtered.body?.detail === "unknown parameter 'round'") return 'missing';
    const found = finderKeys(filtered);
    if (!found) return 'unavailable';
    return found.size === finals.size && [...found].every(key => finals.has(key)) ? 'present' : 'mismatch';
}

const seasons = [2025, 2026];

function travelState(page, season) {
    if (page?.status === 404 && page.body?.detail === 'unknown table cfb.game_locations') return 'missing';
    const rows = page?.body?.data;
    if (page?.status !== 200 || !Array.isArray(rows)) return 'unavailable';
    if (!rows.length) return 'missing';
    if (rows.length !== 1 || !LOCATION_COLUMNS.split(',').every(k => Object.hasOwn(rows[0] ?? {}, k))) return 'unavailable';
    if (!Number.isInteger(rows[0].season)) return 'unavailable';
    if (rows[0].season !== season) return 'mismatch';
    const { game_id, team_id, opponent_id } = rows[0];
    return [game_id, team_id, opponent_id].every(id => /^[1-9]\d*$/.test(String(id))) && String(team_id) !== String(opponent_id)
        ? 'present' : 'unavailable';
}

export async function previewSources(get) {
    const read = async path => {
        try { return await get(path); } catch { return null; }
    };
    const [all, filtered, ...locations] = await Promise.all([
        read(games), read(games + '&round=finals'),
        ...seasons.map(year => read('cfb/game_locations?season=' + year + '&select=season,' + LOCATION_COLUMNS + '&limit=1')),
    ]);
    return [
        { source: 'nba/game_finder', season: 2025, state: roundState(all, filtered),
            controlHttp: all?.status ?? null, http: filtered?.status ?? null },
        ...locations.map((page, i) => ({ source: 'cfb/game_locations', season: seasons[i],
            state: travelState(page, seasons[i]), http: page?.status ?? null })),
    ];
}

// Captured 2027 player and grade identities (projected-box.json.gz). A
// working grade table cannot establish that the player feed has recovered.
const projectionControls = [
    { table: 'projected_box', filter: { game_date: '2026-12-25', game_id: '0022600010', player_id: 203083 },
        metrics: ['team_id', 'before_tip', 'proj_pts'] },
    { table: 'projected_box_grades', filter: { game_date: '2026-12-23', stat: 'pts' },
        metrics: ['n', 'before_tip', 'error'] },
];

// The Dec 23 points capture predates pre-tip collection. Pin the actual
// cohorts and counts rather than inferring completeness from unique rows.
const pointsCohorts = new Map([[false, 340]]);

function matchesId(value, id) {
    return value === id || value === String(id);
}

function projectionState(page, table, where) {
    if (page?.status === 404 && page.body?.detail === 'unknown table nba_stats.' + table) return 'missing';
    const { data, next, count } = page?.body ?? {};
    if (page?.status !== 200 || !Array.isArray(data) || next !== null || count !== data.length) return 'unavailable';
    if (!data.length) return 'missing';
    if (!data.every(r => r && Object.entries(where).every(([key, value]) =>
        key === 'player_id' ? matchesId(r[key], value) : r[key] === value))) return 'mismatch';
    if (!data.every(r => typeof r.before_tip === 'boolean')) return 'unavailable';
    if (table === 'projected_box') {
        if (data.length !== 1 || !matchesId(data[0].team_id, 1610612752)) return 'mismatch';
        return Number.isFinite(data[0].proj_pts) && data[0].proj_pts >= 0 ? 'present' : 'unavailable';
    }
    if (!data.every(r => Number.isSafeInteger(r.n) && r.n > 0 && Number.isFinite(r.error) && r.error >= 0))
        return 'unavailable';
    const counts = new Map(data.map(r => [r.before_tip, r.n]));
    return data.length === pointsCohorts.size && [...pointsCohorts].every(([cohort, n]) => counts.get(cohort) === n)
        ? 'present' : 'mismatch';
}

export async function projectionSources(get) {
    const season = 2027;
    return Promise.all(projectionControls.map(async ({ table, filter, metrics }) => {
        const source = 'nba_stats/' + table;
        const where = { season, ...filter };
        const query = new URLSearchParams({ ...where, select: [...Object.keys(where), ...metrics].join(','), limit: '3' });
        let page;
        try { page = await get(source + '?' + query); } catch { page = null; }
        return { source, season, state: projectionState(page, table, where), http: page?.status ?? null };
    }));
}
