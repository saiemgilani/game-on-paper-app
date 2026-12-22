// The API may cut a full page without a continuation token. Never infer absence from a partial read.
export function rowsOf(body, season) {
    const rows = body?.data;
    return Array.isArray(rows) && body.next === null && body.count === rows.length && rows.length < 10_000
        && rows.every(row => row?.season === season) ? rows : null;
}

// Only the earliest completed regular game is needed. Its count may include later matches.
export function firstGame(body, season) {
    if (Array.isArray(body?.data) && body.data.length === 1 && body.data[0]?.season === season
        && Number.isSafeInteger(body.count) && body.count >= 1) return body.data;
    return body?.data?.length === 0 ? rowsOf(body, season) : null;
}

function calendar(rows, league, type) {
    const ncaa = type === 3 && league !== 'nba' && league !== 'wnba';
    if (!rows || !rows.every(row => row.season_type === type && typeof row.status_type_completed === 'boolean'
        && Number.isInteger(row.id) && typeof row.game_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.game_date)
        && Number.isFinite(Date.parse(row.game_date)) && new Date(row.game_date).toISOString().startsWith(row.game_date)
        && (type !== 2 || row.status_type_completed)
        && (!ncaa || Number.isInteger(row.tournament_id)))) return null;
    // ESPN tournament 22 is the NCAA championship in both schedules. NIT, WBIT and the Crown also use type 3.
    const eligible = rows.filter(row => !ncaa || row.tournament_id === 22)
        .sort((a, b) => a.game_date.localeCompare(b.game_date));
    const finals = eligible.filter(row => row.status_type_completed);
    return {
        scheduled: eligible.length, firstScheduled: eligible[0]?.game_date ?? null,
        firstCompleted: finals[0]?.game_date ?? null, finals: new Set(finals.map(row => row.id)),
    };
}

// A season marker alone cannot establish that the player or coach panel can read its metrics.
export function producerRows(table, rows) {
    if (!rows) return null;
    const id = value => /^[1-9]\d*$/.test(String(value));
    const count = value => Number.isSafeInteger(value) && value >= 0;
    const valid = table === 'ncaa_rapm'
        ? row => id(row.player_id) && Number.isFinite(row.rapm_net) && count(row.off_poss) && count(row.def_poss)
        : row => id(row.team_id) && id(row.coach_id) && typeof row.coach === 'string' && row.coach.trim() && count(row.games);
    return rows.every(valid) ? rows : null;
}

export function regularSeason(schedule, rapm, coaches, control = false) {
    const dates = calendar(schedule, 'college', 2);
    const firstCompleted = dates?.firstCompleted ?? null;
    function grade(rows) {
        if (!rows || !dates || (control && !firstCompleted)) return 'unavailable';
        if (rows.length) return 'present';
        return firstCompleted ? 'missing' : 'waiting';
    }
    return { firstCompleted, ncaa_rapm: grade(rapm), coach_seasons: grade(coaches) };
}

export function postseason(league, schedule, games, teams, players, control = false) {
    const dates = calendar(schedule, league, 3);
    if (!dates || (control && !dates.firstCompleted)) return { state: 'unavailable', reason: 'schedule' };
    const { finals, ...summary } = dates;
    summary.completed = finals.size;
    const college = league !== 'nba' && league !== 'wnba';
    const key = college ? 'run_id' : 'series_id';
    const invalidKey = row => typeof row[key] !== 'string' || !row[key].trim();
    if ([games, teams, players].some(rows => !rows || rows.some(invalidKey))
        || games.some(g => typeof g.completed !== 'boolean' || !Number.isInteger(g.game_id)
            || (college && g.tournament_kind !== 'ncaa'))) {
        return { ...summary, state: 'unavailable', reason: 'series' };
    }
    // An NCAA game has a row per side, including future placeholders. The player feed includes other tournaments.
    const finished = games.filter(g => g.completed);
    if (finished.some(g => !finals.has(g.game_id))) {
        return { ...summary, state: 'unavailable', reason: 'completed games disagree with schedule' };
    }
    const runs = new Set(finished.map(g => g[key]));
    const count = rows => rows.filter(row => runs.has(row[key])).length;
    const gamesCovered = new Map();
    for (const game of finished) {
        if (!gamesCovered.has(game.game_id)) gamesCovered.set(game.game_id, new Set());
        gamesCovered.get(game.game_id).add(game[key]);
    }
    const counts = { games: gamesCovered.size, teams: count(teams), players: count(players) };
    const missing = [];
    if (counts.games !== finals.size || [...gamesCovered.values()].some(ids => ids.size !== (college ? 2 : 1))) {
        missing.push('games');
    }
    for (const [name, rows] of [['teams', teams], ['players', players]]) {
        const keys = new Set(rows.map(row => row[key]));
        if ([...runs].some(key => !keys.has(key))) missing.push(name);
    }
    const state = !finals.size ? 'waiting' : missing.length ? 'missing' : 'present';
    return { ...summary, ...counts, missing, state };
}
