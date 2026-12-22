// Read-only release checks for consumers of new SportsDataverse endpoints.
// Never write upstream responses, customer data or credentials to a report.
import { isDeepStrictEqual } from 'node:util';

const token = process.env.SDV_AUTH_TOKEN;
if (!token) throw new Error('SDV_AUTH_TOKEN required');

async function get(path) {
    const started = Date.now();
    try {
        const response = await fetch('https://data.sportsdataverse.org/v1/' + path, {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        const body = await response.json().catch(() => null);
        return { status: response.status, ms: Date.now() - started, body };
    } catch { return { status: null, ms: Date.now() - started, body: null }; }
}

function report(sample, passed, details) {
    console.log(JSON.stringify({ sample, passed, ...details }));
    if (!passed) process.exitCode = 1;
}

// A 200 for an empty response or a fallback to four reads is insufficient.
for (const [league, id] of [['cfb', 4433971], ['nfl', 16800]]) {
    const path = league + '/players/' + id;
    const individual = {};
    for (const [key, suffix] of Object.entries({ player: '', seasons: '/seasons', games: '/games?season=2024', splits: '/splits?season=2024' })) {
        const { status, body } = await get(path + suffix);
        individual[key] = status === 200 ? (suffix ? body?.data : body) : null;
    }
    for (const season of [2024, null]) {
        const { status, ms, body } = await get(path + '/page' + (season ? '?season=' + season : ''));
        const matched = Object.entries(individual).every(([key, value]) => {
            if (key === 'player') return value && typeof value === 'object' && Object.keys(value).length && isDeepStrictEqual(body?.player, value);
            if (!season && (key === 'games' || key === 'splits')) return isDeepStrictEqual(body?.[key], []);
            return Array.isArray(value) && value.length && isDeepStrictEqual(body?.[key], value);
        });
        report(path, status === 200 && body?.league === league && String(body.espn_id) === String(id) && body.season === season && matched,
            { season, status, ms, matched });
    }
}

for (const [league, q] of [['nfl', 'Chiefs'], ['nba', 'Lakers'], ['wnba', 'Liberty'], ['mbb', 'Duke'], ['wbb', 'UConn']]) {
    const { status, ms, body } = await get('search?' + new URLSearchParams({ league, q, types: 'team,player,game' }));
    const ok = Array.isArray(body) && body.length > 0 && body.every(row => row?.league === league && row.id && row.label)
        && body.some(row => row.type === 'team');
    report(league + '/search', status === 200 && ok, { status, ms, rows: Array.isArray(body) ? body.length : 0 });
}
