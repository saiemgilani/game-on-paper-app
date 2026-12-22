import { firstGame, postseason, producerRows, regularSeason, rowsOf } from './basketball-freshness.mjs';

// Keep the CLI and the nightly evidence run on the same schedule, coverage and pagination contract.
export async function seasonReport(league, season, current, meta, get, includeRegular = true) {
    const college = league !== 'nba' && league !== 'wnba';
    const series = college ? 'tournament_run' : 'playoff_series';
    const key = college ? 'run_id' : 'series_id';
    const sources = {};
    let incomplete = false;
    async function read(table, select, filters = {}) {
        const params = new URLSearchParams({ season: String(season), select, limit: '10000', ...filters });
        const { body, status: http } = await get(`${league}/${table}?${params}`);
        const page = http !== 200 ? null : filters.limit === '1' ? firstGame(body, season) : rowsOf(body, season);
        const rows = ['ncaa_rapm', 'coach_seasons'].includes(table) ? producerRows(table, page) : page;
        const stamp = meta?.[`${league}.${table}`];
        const ingestedAt = typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)) ? stamp : null;
        const source = table === 'schedule' ? `schedule_type_${filters.season_type}` : table;
        sources[source] = { http, rows: rows?.length ?? null, ingestedAt };
        if (!rows || !ingestedAt) incomplete = true;
        return rows;
    }

    const scheduleColumns = 'season,id,game_date,status_type_completed,season_type';
    const schedule = await read('schedule', scheduleColumns + (college ? ',tournament_id' : ''), { season_type: '3' });
    const control = season !== current;
    let regular = {};
    if (college && includeRegular) {
        // A single completed regular season game is sufficient to establish that play began.
        const first = await read('schedule', scheduleColumns, {
            season_type: '2', status_type_completed: 'true', limit: '1', order: 'game_date',
        });
        regular = regularSeason(first, await read('ncaa_rapm', 'season,player_id,rapm_net,off_poss,def_poss'),
            await read('coach_seasons', 'season,team_id,coach_id,coach,games'), control);
    }
    const games = await read(series + '_games', `season,game_id,completed,${key}` + (college ? ',tournament_kind,team_id' : ',home_team_id,away_team_id'),
        college ? { tournament_kind: 'ncaa' } : {});
    const teams = await read(series + '_teams', 'season,team_id,games,pts,' + key);
    const players = await read(series + '_players', 'season,team_id,athlete_id,pts,' + key);
    const result = postseason(league, schedule, games, teams, players, control);
    if (result.state === 'present') {
        result.missing = missingSides(college, games, teams, players);
        if (result.missing.length) result.state = 'missing';
    }
    return { league, season, regular, postseason: result, sources, incomplete, control };
}

// Match each completed side to one team total and its player box. A single
// series key cannot prove coverage of the other team or of a partial box.
export function missingSides(college, games, teams, players) {
    const key = college ? 'run_id' : 'series_id';
    const required = new Map();
    const runs = new Set();
    const side = (row, id) => JSON.stringify([row[key], id]);
    const missing = new Set();
    for (const game of games) {
        if (!game.completed) continue;
        runs.add(game[key]);
        const ids = college ? [game.team_id] : [game.home_team_id, game.away_team_id];
        if (new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
            missing.add('games');
        }
        for (const id of ids) {
            const k = side(game, id);
            if (!required.has(k)) required.set(k, new Set());
            required.get(k).add(game.game_id);
        }
    }
    const totals = new Map();
    for (const team of teams) {
        if (!runs.has(team[key])) continue;
        const k = side(team, team.team_id);
        if (!required.has(k) || totals.has(k) || team.games !== required.get(k).size ||
            !Number.isSafeInteger(team.pts) || team.pts < 0) missing.add('teams');
        totals.set(k, team.pts);
    }
    const boxes = new Map();
    for (const player of players) {
        if (!runs.has(player[key])) continue;
        const k = side(player, player.team_id);
        if (!boxes.has(k)) boxes.set(k, new Map());
        const box = boxes.get(k);
        if (!required.has(k) || !Number.isSafeInteger(player.athlete_id) || player.athlete_id <= 0 ||
            box.has(player.athlete_id) || !Number.isSafeInteger(player.pts) || player.pts < 0) missing.add('players');
        box.set(player.athlete_id, player.pts);
    }
    for (const k of required.keys()) {
        if (!totals.has(k)) missing.add('teams');
        const box = boxes.get(k);
        if (!box || box.size < 5 || [...box.values()].reduce((sum, pts) => sum + pts, 0) !== totals.get(k)) {
            missing.add('players');
        }
    }
    return [...missing];
}

export function seriesEvidence({ league, season, postseason: result, incomplete, control }) {
    const read = league + '/postseason coverage ' + season;
    if (incomplete || result.state === 'unavailable' || (control && result.state === 'waiting')) {
        return { read, status: 'fail', reason: 'incomplete schedule, series or ingestion metadata' };
    }
    if (result.state === 'missing') {
        return { read, status: 'fail', reason: result.completed + ' eligible finals, missing ' + result.missing.join(', ') };
    }
    // Waiting is a calendar observation, never a pass for the current postseason.
    if (result.state === 'waiting') {
        return { read, status: 'warn', reason: 'no eligible final yet, recheck at the first final' };
    }
    return { read, status: 'pass', reason: result.completed + ' eligible finals covered' };
}

// Table freshness alone missed a WNBA schema lag. Use the same league IDs as the page.
// 1022600040 is the WNBA crosswalk ID for ESPN 401856929. The API may ignore
// unknown filters, so validate the returned ID before accepting either result.
export async function wnbaEvidence(flag, get) {
    const style = flag === 'wnba-play-styles';
    if (!style && flag !== 'bball-two-for-one') throw new Error('Unknown WNBA sample');
    const read = style ? 'wnba/player_play_styles' : 'wnba_stats/possessions';
    // Exercise the union of the game and season projections in resources/twoForOne.ts.
    const fields = ['offense_team_id', 'two_for_one', 'change_clock', 'extra_possession',
        'sequence_net', 'first_shot_clock', 'margin_at_change', 'is_garbage_time'];
    const query = style
        ? 'season=2025&wnba_player_id=1629481&select=season,wnba_player_id,min,archetype,second_archetype,margin'
        : 'season=2026&game_id=1022600040&select=game_id,period,' + fields.join(',');
    const { status: http, body } = await get(read + '?' + query + '&limit=1');
    const row = body?.data?.length === 1 && Array.isArray(body.data) ? body.data[0] : null;
    const valid = http === 200 && !!row && (style
        ? row.season === 2025 && row.wnba_player_id === 1629481 && typeof row.archetype === 'string' && !!row.archetype.trim()
          && Number.isFinite(row.min) && row.min > 0 && Number.isFinite(row.margin)
          && typeof row.second_archetype === 'string' && !!row.second_archetype.trim()
        : (row.game_id === '1022600040' || row.game_id === 1022600040) && Number.isInteger(row.period) &&
          fields.every(key => Object.hasOwn(row, key)));
    return { read, http, status: valid ? 'pass' : 'fail', reason: valid
        ? (style ? '2025 player archetype present' : 'game and season fields available, inspect marked plays separately')
        : (http === 200 ? 'missing sample or incorrect identity or fields' : 'sample HTTP ' + http) };
}
