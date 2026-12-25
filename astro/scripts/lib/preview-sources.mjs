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
