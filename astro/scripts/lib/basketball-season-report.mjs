import { firstGame, postseason, producerRows, regularSeason, rowsOf } from './basketball-freshness.mjs';

const scheduleColumns = 'season,id,game_date,status_type_completed,season_type';

function seasonReader(league, season, meta, get) {
    const sources = {};
    async function read(table, select, filters = {}) {
        const params = new URLSearchParams({ season: String(season), select, limit: '10000', ...filters });
        const { body, status: http } = await get(`${league}/${table}?${params}`);
        const page = http !== 200 ? null : filters.limit === '1' ? firstGame(body, season) : rowsOf(body, season);
        const rows = ['ncaa_rapm', 'coach_seasons'].includes(table) ? producerRows(table, page) : page;
        const stamp = meta?.[`${league}.${table}`];
        const ingestedAt = typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)) ? stamp : null;
        const source = table === 'schedule' ? `schedule_type_${filters.season_type}` : table;
        sources[source] = { http, rows: rows?.length ?? null, ingestedAt };
        if (table === 'coach_seasons') {
            // Midseason changes can produce several coaching rows for one team.
            sources[source].teamsWithGames = rows
                ? new Set(rows.filter(row => row.games > 0).map(row => String(row.team_id))).size : null;
        }
        return rows;
    }
    return { sources, read };
}

function incomplete(sources) {
    return Object.values(sources).some(source => source.rows === null || !source.ingestedAt);
}

async function readRegular(read, control) {
    // A single completed regular season game is sufficient to establish that play began.
    const first = await read('schedule', scheduleColumns, {
        season_type: '2', status_type_completed: 'true', limit: '1', order: 'game_date',
    });
    return regularSeason(first, await read('ncaa_rapm', 'season,player_id,rapm_net,off_poss,def_poss'),
        await read('coach_seasons', 'season,team_id,coach_id,coach,games'), control);
}

// Skip unrelated tournament and play-by-play calls when checking coach coverage.
export async function collegeRegularReport(league, season, current, meta, get) {
    const { sources, read } = seasonReader(league, season, meta, get);
    const control = season !== current;
    const regular = await readRegular(read, control);
    return { league, season, regular, sources, incomplete: incomplete(sources), control };
}

// Keep the CLI and the nightly evidence run on the same schedule, coverage and pagination contract.
export async function seasonReport(league, season, current, meta, get, includeRegular = true) {
    const college = league !== 'nba' && league !== 'wnba';
    const series = college ? 'tournament_run' : 'playoff_series';
    const key = college ? 'run_id' : 'series_id';
    const { sources, read } = seasonReader(league, season, meta, get);
    const schedule = await read('schedule', scheduleColumns + (college ? ',tournament_id' : ''), { season_type: '3' });
    const control = season !== current;
    let regular = {};
    if (college && includeRegular) {
        regular = await readRegular(read, control);
    }
    const games = await read(series + '_games', `season,game_id,completed,${key}` + (college ? ',tournament_kind,team_id' : ',home_team_id,away_team_id'),
        college ? { tournament_kind: 'ncaa' } : {});
    const teams = await read(series + '_teams', 'season,team_id,games,pts,' + key);
    const players = await read(series + '_players', 'season,team_id,athlete_id,pts,' + key);
    const result = postseason(league, schedule, games, teams, players, control);
    if (result.state === 'present') {
        const teamScores = college ? await teamOnlyPoints(games, teams, players, async id => {
            const query = new URLSearchParams({ season: String(season), game_id: String(id),
                select: 'season,game_id,team_id,scoring_play,text,score_value,athlete_id_1', limit: '10000' });
            const { body, status } = await get(league + '/pbp?' + query);
            return status === 200 ? rowsOf(body, season) : null;
        }) : [];
        result.missing = missingSides(college, games, teams, players, teamScores);
        result.teamOnlyPoints = teamScores.reduce((sum, play) => sum + play.score_value, 0);
        if (result.missing.length) result.state = 'missing';
    }
    return { league, season, regular, postseason: result, sources, incomplete: incomplete(sources), control };
}

// Some official team totals include baskets credited to the team alone. Only
// count explicit scoring plays without an athlete, on the exact run and team.
// Bound the extra reads even on a widespread outage. Unproven gaps still fail.
export async function teamOnlyPoints(games, teams, players, load) {
    const sums = new Map();
    for (const p of players) sums.set(p.run_id, (sums.get(p.run_id) ?? 0) + p.pts);
    const gaps = new Set(teams.filter(t => sums.has(t.run_id) && sums.get(t.run_id) < t.pts).map(t => t.run_id));
    const scores = [];
    const seen = new Map();
    for (const game of games) {
        if (!game.completed || !gaps.has(game.run_id)) continue;
        if (!seen.has(game.game_id)) {
            if (seen.size >= 8) break;
            seen.set(game.game_id, await load(game.game_id));
        }
        const plays = seen.get(game.game_id);
        if (!plays?.length || plays.some(p => p.game_id !== game.game_id)) continue;
        for (const play of plays) {
            if (play.team_id === game.team_id && play.scoring_play === true && play.athlete_id_1 === null &&
                /^team\s+makes\b/i.test(play.text) && [1, 2, 3].includes(play.score_value)) {
                scores.push({ run_id: game.run_id, team_id: game.team_id, score_value: play.score_value });
            }
        }
    }
    return scores;
}

// Match each completed side to one team total and its player box. A single
// series key cannot prove coverage of the other team or of a partial box.
export function missingSides(college, games, teams, players, teamScores = []) {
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
        const teamPoints = teamScores.filter(play => side(play, play.team_id) === k)
            .reduce((sum, play) => sum + play.score_value, 0);
        if (!box || box.size < 5 || [...box.values()].reduce((sum, pts) => sum + pts, teamPoints) !== totals.get(k)) {
            missing.add('players');
        }
    }
    return [...missing];
}

// Interpret the pair together. A quiet postseason needs a healthy prior
// control. This context never replaces or improves a source's raw grade.
export function seasonContext(current, prior) {
    const series = current.postseason;
    const college = ['mbb', 'wbb'].includes(current.league);
    const verified = !current.control && prior?.control && prior.season === current.season - 1
        && prior.league === current.league && !prior.incomplete && !current.incomplete
        && prior.postseason.state === 'present' && prior.postseason.completed > 0;
    const waiting = series.state === 'waiting' && series.completed === 0;
    const postseason = !verified ? 'verify-sources'
        : waiting && !series.scheduled ? 'verify-schedule'
        : waiting ? 'await-first-final'
        : series.state === 'present' ? 'covered' : 'investigate';
    const context = { postseason, controlSeason: verified ? prior.season : null };
    if (!college) return context;
    // Served rows do not provide the producer's eligible-team denominator.
    // Report the last observed season without calling it a coverage control.
    const lastCoachSeason = verified && prior.regular.coach_seasons === 'present' ? prior.season : null;
    const coaches = !verified || current.regular.coach_seasons === 'unavailable' ? 'verify-sources'
        : current.regular.coach_seasons === 'present' ? 'check-producer-coverage'
        : !current.regular.firstCompleted ? 'await-regular-season'
        : 'verify-season-build';
    return { ...context, coaches, lastCoachSeason, producerCoverage: 'unverified' };
}

export function seriesEvidence({ league, season, postseason: result, incomplete = false, control = false }) {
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
