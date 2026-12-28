// Keep page availability separate from producer parity and publication approval.
import { nflListing } from './nfl-listing.mjs';
import { COORDINATOR_COLUMNS, COORDINATOR_LIMIT } from '../../src/resources/sdv/footballChecks.ts';

async function read(get, path) {
    try { return await get(path); } catch { return null; }
}

function complete(page, limit) {
    const { data, count, next } = page?.body ?? {};
    return page?.status === 200 && Array.isArray(data) && data.length === count && count < limit && next === null;
}

// These three controls are also in tools/cfb_coverage.py. When the marker
// is absent, establish row presence separately without claiming completeness.
const controls = [[2007, 272580024, 2], [2010, 302450005, 3], [2024, 401628333, 5]];
async function storySource(get, [season, game, periods]) {
    const source = 'cfb/game_story_summary';
    const path = `${source}?season=${season}&game_id=${game}&select=game_id,n_periods`;
    const page = await read(get, path + ',pbp_partial&limit=2');
    const http = page?.status ?? null;
    const base = { source, game, season, http };
    const unsupported = http === 400 && page.body?.detail === "unknown select column(s) ['pbp_partial']";
    const sample = unsupported ? await read(get, path + '&limit=2') : page;
    const result = unsupported ? { ...base, controlHttp: sample?.status ?? null, marker: 'missing' } : base;
    if (!complete(sample, 2)) return { ...result, state: 'unavailable' };
    const [row] = sample.body.data;
    if (!sample.body.data.length) return { ...result, state: 'missing', row: 'missing' };
    if (row?.game_id !== game || row.n_periods !== periods) return { ...result, state: 'mismatch' };
    if (unsupported) return { ...result, state: 'missing', row: 'present' };
    return { ...result, state: row.pbp_partial === (periods < 4) ? 'present' : 'mismatch' };
}

// Exercise the page's full projection and limit. The captured KC rows cover
// the latest offense, 2024 defense and a multi-season career, respectively.
async function coordinatorSource(get, season) {
    const source = 'nfl/coordinator_seasons';
    const page = await read(get, `${source}?select=${COORDINATOR_COLUMNS}&limit=${COORDINATOR_LIMIT}`);
    const http = page?.status ?? null;
    const base = { source, season, http };
    if (http === 404 && page.body?.detail === 'unknown table nfl.coordinator_seasons') return { ...base, state: 'missing' };
    if (!complete(page, COORDINATOR_LIMIT)) return { ...base, state: 'unavailable' };
    const rows = page.body.data;
    const fields = COORDINATOR_COLUMNS.split(',');
    if (!rows.every(r => r && fields.every(k => Object.hasOwn(r, k)) && Number.isSafeInteger(r.season)
        && Number.isSafeInteger(r.team_id) && ['offense', 'defense'].includes(r.side) && Number.isFinite(r.rating))) {
        return { ...base, state: 'mismatch' };
    }
    const latest = rows.reduce((year, r) => Math.max(year, r.season), 0);
    const views = {
        current: latest === season && rows.some(r => r.season === latest && r.team_id === 12 && r.side === 'offense'),
        defense: rows.some(r => r.season === 2024 && r.team_id === 12 && r.side === 'defense'),
        career: [2023, 2024, 2025].every(year => rows.some(r => r.season === year && r.team_id === 12
            && r.side === 'offense' && r.coach_id === 'matt-nagy' && r.share === 1)),
    };
    return { ...base, views, state: Object.values(views).every(Boolean) ? 'present' : 'missing' };
}

export function footballSources(get, season) {
    return Promise.all([
        nflListing(get, 'nfl.coordinator_seasons', () => coordinatorSource(get, season)),
        ...controls.map(control => storySource(get, control)),
    ]);
}
