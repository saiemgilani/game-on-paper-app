// Compare the season table to an independent aggregation of the served game rows.
// Keep identities and values local. Public evidence contains only aggregate counts.
const limit = 10_000;
const id = value => (typeof value === 'string' || typeof value === 'number') && /^[1-9]\d*$/.test(String(value));
const count = value => Number.isSafeInteger(value) && value >= 0;

function identity(row) {
    const player = row.player_id === null && typeof row.player_name === 'string' && row.player_name.trim()
        ? 'name:' + row.player_name : id(row.player_id) ? row.player_id : null;
    return id(row.pos_team_id) && player ? row.pos_team_id + '/' + player : null;
}

function complete(body) {
    return Array.isArray(body?.data) && body.data.length > 0 && body.data.length < limit
        && body.count === body.data.length && body.next === null;
}

export function compareUsage(season, games, published) {
    const read = 'nfl/usage_players?season=' + season;
    const fail = reason => ({ read, status: 'fail', reason });
    if (!complete(games) || !complete(published)) return fail('empty or incomplete NFL usage data');
    const valid = row => row?.season === season && identity(row) && count(row.opportunities) && count(row.touches)
        && row.touches <= row.opportunities;
    const expected = new Map(), types = new Map(), excluded = new Set(), seen = new Set();
    for (const row of games.data) {
        if (!valid(row) || !id(row.game_id) || ![1, 2, 3].includes(row.season_type)
            || !count(row.team_touches) || row.team_touches < row.touches) return fail('invalid game usage row');
        const game = String(row.game_id), key = identity(row);
        const token = game + '/' + key;
        if (seen.has(token) || (types.has(game) && types.get(game) !== row.season_type)) return fail('inconsistent game usage identity');
        seen.add(token);
        types.set(game, row.season_type);
        // Like the producer, exclude exhibition games for both sides.
        const team = Number(row.pos_team_id);
        if (row.season_type === 1 || (team > 30 && team !== 33 && team !== 34)) excluded.add(game);
    }
    for (const row of games.data) {
        if (excluded.has(String(row.game_id))) continue;
        const key = identity(row);
        const total = expected.get(key) ?? { games: 0, touches: 0, opportunities: 0, team: 0 };
        total.games++;
        total.touches += row.touches;
        total.opportunities += row.opportunities;
        // The denominator includes only games with a credit for this player.
        total.team += row.team_touches;
        expected.set(key, total);
    }
    if (!expected.size) return fail('no regular-season or postseason player credits');
    const keys = new Set();
    let extra = 0, changed = 0;
    for (const row of published.data) {
        if (!valid(row) || !count(row.games) || !row.games) return fail('invalid season usage row');
        const key = identity(row);
        if (keys.has(key)) return fail('duplicate season usage row');
        keys.add(key);
        const total = expected.get(key);
        if (!total) { extra++; continue; }
        const shareMatches = total.team === 0 ? row.touch_share === null
            : Number.isFinite(row.touch_share) && Math.abs(row.touch_share - total.touches / total.team) <= 1e-9;
        if (row.games !== total.games || row.opportunities !== total.opportunities
            || row.touches !== total.touches || !shareMatches) changed++;
    }
    const missing = expected.size - (keys.size - extra);
    const summary = { excludedGames: excluded.size, expected: expected.size, extra, missing, changed };
    return missing || extra || changed
        ? { ...summary, ...fail(`NFL usage parity: ${extra} extra, ${missing} missing, ${changed} different player-team rows`) }
        : { ...summary, read, status: 'pass', reason: `${expected.size} player-team rows matched counted games` };
}

export async function checkUsage(api, season, getJson) {
    const columns = 'season,pos_team_id,player_id,player_name,touches,opportunities,';
    const query = (table, rest) => getJson(`${api}nfl/${table}?season=${season}&select=${columns}${rest}&limit=${limit}`);
    const games = await query('adv_player_usage', 'game_id,season_type,team_touches');
    const board = await query('usage_players', 'games,touch_share');
    const failed = [games, board].find(result => result.status !== 200);
    if (failed) return { read: 'nfl/usage_players?season=' + season, status: 'fail', reason: 'NFL usage HTTP ' + failed.status };
    return compareUsage(season, games.body, board.body);
}
