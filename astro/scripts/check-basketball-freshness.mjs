// Read-only diagnosis for basketball E1 freshness warnings. Never changes a flag grade.
import { expectedSeason } from './lib/flag-evidence-checks.mjs';
import { firstGame, postseason, producerRows, regularSeason, rowsOf } from './lib/basketball-freshness.mjs';

const token = process.env.SDV_AUTH_TOKEN;
if (!token?.trim()) {
    console.error('Set SDV_AUTH_TOKEN before running the basketball checks.');
    process.exit(2);
}
const asOf = new Date();
let code = 0;

async function get(path) {
    try {
        const res = await fetch('https://data.sportsdataverse.org/v1/' + path, {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        return { http: res.status, body: res.ok ? await res.json() : null };
    } catch { return { http: null, body: null }; }
}

const meta = (await get('meta')).body?.datasets;
for (const league of ['wbb', 'mbb', 'nba']) {
    const current = expectedSeason(league, asOf);
    const college = league !== 'nba';
    const series = college ? 'tournament_run' : 'playoff_series';
    const key = college ? 'run_id' : 'series_id';
    for (const season of [current, current - 1]) {
        const sources = {};
        async function read(table, select, filters = {}) {
            const params = new URLSearchParams({ season: String(season), select, limit: '10000', ...filters });
            const { body, http } = await get(`${league}/${table}?${params}`);
            const page = filters.limit === '1' ? firstGame(body, season) : rowsOf(body, season);
            const rows = ['ncaa_rapm', 'coach_seasons'].includes(table) ? producerRows(table, page) : page;
            const stamp = meta?.[`${league}.${table}`];
            const ingestedAt = typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)) ? stamp : null;
            const source = table === 'schedule' ? `schedule_type_${filters.season_type}` : table;
            sources[source] = { http, rows: rows?.length ?? null, ingestedAt };
            if (!rows || !ingestedAt) code = 2;
            return rows;
        }

        const scheduleColumns = 'season,id,game_date,status_type_completed,season_type';
        const schedule = await read('schedule', scheduleColumns + (college ? ',tournament_id' : ''), { season_type: '3' });
        const control = season !== current;
        let regular = {};
        if (college) {
            // A single completed regular season game is sufficient to establish that play began.
            const first = await read('schedule', scheduleColumns, {
                season_type: '2', status_type_completed: 'true', limit: '1', order: 'game_date',
            });
            regular = regularSeason(first, await read('ncaa_rapm', 'season,player_id,rapm_net,off_poss,def_poss'),
                await read('coach_seasons', 'season,team_id,coach_id,coach,games'), control);
        }
        const games = await read(series + '_games', `season,game_id,completed,${key}` + (college ? ',tournament_kind' : ''),
            college ? { tournament_kind: 'ncaa' } : {});
        const teams = await read(series + '_teams', 'season,' + key);
        const players = await read(series + '_players', 'season,' + key);
        const result = postseason(league, schedule, games, teams, players, control);
        const states = [result.state, regular.ncaa_rapm, regular.coach_seasons];
        if (states.includes('missing')) code = Math.max(code, 1);
        if (states.includes('unavailable')) code = 2;
        console.log(JSON.stringify({ asOf: asOf.toISOString(), league, season, regular, postseason: result, sources }));
    }
}
process.exitCode = code;
