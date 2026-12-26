// Compare the season table to an independent aggregation of the served game rows.
// Keep identities and values local. Public evidence contains only aggregate counts.
const limit = 10_000;
const id = value => (typeof value === 'string' || typeof value === 'number') && /^[1-9]\d*$/.test(String(value));
const count = value => Number.isSafeInteger(value) && value >= 0;

const franchise = team => Number(team) <= 30 || Number(team) === 33 || Number(team) === 34;

function identity(row) {
    const player = row.player_id === null && typeof row.player_name === 'string' && row.player_name.trim()
        ? 'name:' + row.player_name : id(row.player_id) ? row.player_id : null;
    return id(row.pos_team_id) && player ? row.pos_team_id + '/' + player : null;
}

function complete(body, allowEmpty = false) {
    return Array.isArray(body?.data) && (allowEmpty || body.data.length > 0) && body.data.length < limit
        && body.count === body.data.length && body.next === null;
}

/** @param {(side: object) => void} [onDifference] Operator diagnostics only. */
export function compareUsage(season, games, published, onDifference) {
    const read = 'nfl/usage_players?season=' + season;
    const fail = reason => ({ read, status: 'fail', reason });
    if (!complete(games) || !complete(published)) return fail('empty or incomplete NFL usage data');
    const valid = row => row?.season === season && identity(row) && count(row.opportunities) && count(row.touches)
        && row.touches <= row.opportunities && count(row.team_touches) && row.team_touches >= row.touches;
    const expected = new Map(), types = new Map(), excluded = new Set(), seen = new Set();
    const denominators = new Map();
    for (const row of games.data) {
        if (!valid(row) || !id(row.game_id) || ![1, 2, 3].includes(row.season_type)) return fail('invalid game usage row');
        const side = row.game_id + '/' + row.pos_team_id;
        const credit = denominators.get(side) ?? {
            game: String(row.game_id), team: String(row.pos_team_id), total: row.team_touches, assigned: 0,
        };
        if (credit.total !== row.team_touches) return fail('inconsistent game team touches');
        credit.assigned += row.touches;
        denominators.set(side, credit);
        const game = String(row.game_id), key = identity(row);
        const token = game + '/' + key;
        if (seen.has(token) || (types.has(game) && types.get(game) !== row.season_type)) return fail('inconsistent game usage identity');
        seen.add(token);
        types.set(game, row.season_type);
        // Like the producer, exclude exhibition games for both sides.
        if (row.season_type === 1 || !franchise(row.pos_team_id)) excluded.add(game);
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
            || row.touches !== total.touches || row.team_touches !== total.team || !shareMatches) changed++;
    }
    const missing = expected.size - (keys.size - extra);
    // Team totals include plays without an identified player. A shortfall
    // warrants review, but only over-credit is impossible by construction.
    let unattributedTouches = 0, overcreditedSides = 0;
    for (const { game, team, total, assigned } of denominators.values()) {
        if (excluded.has(game)) continue;
        if (assigned !== total) onDifference?.({ game, team, teamTouches: total, creditedTouches: assigned });
        if (assigned > total) overcreditedSides++;
        else unattributedTouches += total - assigned;
    }
    const summary = { excludedGames: excluded.size, expected: expected.size, extra, missing, changed,
        unattributedTouches, overcreditedSides };
    if (overcreditedSides) return { ...summary, ...fail(`NFL usage: player touches exceed team totals on ${overcreditedSides} game sides`) };
    return missing || extra || changed
        ? { ...summary, ...fail(`NFL usage parity: ${extra} extra, ${missing} missing, ${changed} different player-team rows`) }
        : { ...summary, read, status: 'pass', reason: `${expected.size} player-team rows matched counted games` };
}

// A matching board can still be missing the same game as the credits. Check both franchises independently.
function coverage(season, games, schedule, onGap, onSchedule) {
    if (!complete(schedule)) return { reason: 'empty or incomplete NFL schedule' };
    // A complete empty response means every final lacks credits. Only a
    // truncated response makes it unsafe to identify individual gaps.
    if (!complete(games, true)) return { reason: 'incomplete game credits' };
    const seen = new Set(), finals = new Map();
    for (const row of schedule.data) {
        if (row?.season !== season || !id(row.game_id) || ![1, 2, 3].includes(row.season_type_id)
            || typeof row.completed !== 'boolean' || !id(row.home_id) || !id(row.away_id)
            || String(row.home_id) === String(row.away_id) || seen.has(String(row.game_id))) {
            return { reason: 'invalid or duplicate NFL schedule row' };
        }
        const game = String(row.game_id);
        seen.add(game);
        if (!row.completed || row.season_type_id === 1 || !franchise(row.home_id) || !franchise(row.away_id)) continue;
        finals.set(game, { type: row.season_type_id, home: String(row.home_id), away: String(row.away_id) });
    }
    onSchedule?.(schedule.data);
    if (!finals.size) return { reason: 'no completed NFL franchise games' };
    const exhibitions = new Set(games.data.filter(row => row && !franchise(row.pos_team_id)).map(row => String(row.game_id)));
    const unexpected = new Set();
    for (const row of games.data) {
        if (!row || row.season_type === 1 || exhibitions.has(String(row.game_id))) continue;
        const game = String(row.game_id);
        const final = finals.get(game);
        const team = String(row.pos_team_id);
        if (!final || final.type !== row.season_type || (team !== final.home && team !== final.away)) unexpected.add(game);
        else {
            final.credited ??= new Set();
            final.credited.add(team);
        }
    }
    let missingGames = 0, partialGames = 0;
    for (const [game, { type, home, away, credited }] of finals) {
        if (onGap && (!credited || credited.size < 2)) {
            const missingSides = ['home', 'away'].filter(side => !credited?.has(side === 'home' ? home : away));
            onGap(game, { season, type, home, away, missingSides });
        }
        if (!credited) missingGames++;
        else if (credited.size < 2) partialGames++;
    }
    const counts = { completedGames: finals.size, missingGames, partialGames, unexpectedGames: unexpected.size };
    if (!missingGames && !partialGames && !unexpected.size) return counts;
    return { ...counts, reason: `NFL schedule: ${missingGames} missing, ${partialGames} one-sided, ${unexpected.size} unexpected games` };
}

/**
 * @param {(game: string, details: object) => void} [onGap] Record missing credits for operator review.
 * @param {(rows: unknown[]) => void} [onSchedule] Inspect the same schedule snapshot.
 * @param {(side: object) => void} [onDifference] Report game sides to the operator only.
 */
export async function checkUsage(api, season, getJson, onGap, onSchedule, onDifference) {
    const columns = 'season,pos_team_id,player_id,player_name,touches,opportunities,team_touches,';
    const query = (table, rest) => getJson(`${api}nfl/${table}?season=${season}&select=${columns}${rest}&limit=${limit}`);
    const games = await query('adv_player_usage', 'game_id,season_type');
    const board = await query('usage_players', 'games,touch_share');
    // Preserve flag evidence's fail-fast behavior. Only the operator monitor
    // needs a schedule if the season board is unavailable.
    const failed = [games, board].find(result => result.status !== 200);
    if (failed && (!onGap || games.status !== 200)) {
        return { read: 'nfl/usage_players?season=' + season, status: 'fail', reason: 'NFL usage HTTP ' + failed.status };
    }
    const schedule = await getJson(`${api}nfl/espn_schedule?season=${season}&select=season,game_id,season_type_id,completed,home_id,away_id&limit=${limit}`);
    const parity = board.status === 200 ? compareUsage(season, games.body, board.body, onDifference)
        : { read: 'nfl/usage_players?season=' + season, status: 'fail', reason: 'NFL usage HTTP ' + board.status };
    const { reason, ...counts } = schedule.status === 200 ? coverage(season, games.body, schedule.body, onGap, onSchedule)
        : { reason: 'NFL schedule HTTP ' + schedule.status };
    const result = { ...parity, ...counts, parity: parity.status };
    return reason ? { ...result, status: 'fail', reason: reason + '; ' + parity.reason } : result;
}

// nfl-raw stores ESPN summaries. Plays belong to the drive list, not the root.
export function rawGameState({ game, season, type, home, away }, data) {
    const header = data?.header;
    const competition = header?.competitions?.[0];
    const matches = (actual, expected) => id(actual) && String(actual) === expected;
    if (!matches(header?.id, game) || !Array.isArray(header.competitions) || header.competitions.length !== 1
        || !matches(competition?.id, game)) return 'wrong game';
    if (header.season?.year !== season || header.season.type !== type) return 'season mismatch';
    const teams = competition.competitors;
    if (!Array.isArray(teams) || teams.length !== 2
        || !teams.some(t => t?.homeAway === 'home' && matches(t.team?.id, home))
        || !teams.some(t => t?.homeAway === 'away' && matches(t.team?.id, away))) return 'team mismatch';
    const status = competition.status?.type;
    if (status?.completed === false && ((status.state === 'pre' && status.name === 'STATUS_SCHEDULED')
        || (status.state === 'in' && status.name === 'STATUS_IN_PROGRESS'))) return 'not final';
    if (status?.completed !== true || status.state !== 'post' || status.name !== 'STATUS_FINAL') return 'unverified final';
    const drives = data.drives?.previous;
    const plays = Array.isArray(drives) ? drives.flatMap(d => Array.isArray(d?.plays) ? d.plays : []) : [];
    if (!plays.some(play => id(play?.id))) return 'no plays';
    // A final header can arrive ahead of the last drive. A kickoff alone
    // must not direct the operator past the raw feed to credit ingestion.
    const last = plays.at(-1);
    if (!id(last?.id) || last.type?.text !== 'End of Game' || !count(last.period?.number)
        || last.period.number < 4 || !plays.some(play => id(play?.id) && String(play.id) !== String(last.id)
            && play.period?.number === 1)) {
        return 'unverified play span';
    }
    for (const side of ['home', 'away']) {
        const score = teams.find(t => t.homeAway === side).score;
        const points = last[side + 'Score'];
        if (!count(points) || (score !== points && score !== String(points))) return 'unverified play score';
    }
    return 'final with plays';
}

// The season totals use only the served schedule. A public scoreboard can
// independently show a final that has not reached that schedule yet.
function reviewDay(season, rows, { day, events }) {
    const unknown = { review: { day, status: 'unverified' }, scheduleGaps: [] };
    if (!rows || !Array.isArray(events) || !events.length) return unknown;
    const schedule = new Map(rows.map(row => [String(row.game_id), row]));
    const seen = new Set(), conflicts = [], scheduleGaps = [];
    let finals = 0;
    const eastern = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
    });
    for (const event of events) {
        const game = String(event?.id);
        const match = event?.competitions?.[0];
        const status = match?.status?.type;
        if (!id(event?.id) || seen.has(game) || !Array.isArray(event.competitions) || event.competitions.length !== 1
            || !id(match?.id) || String(match.id) !== game || event.season?.year !== season
            || ![1, 2, 3].includes(event.season.type) || typeof event.date !== 'string' || !Number.isFinite(Date.parse(event.date))
            || !/(?:Z|[+-]\d{2}:\d{2})$/.test(event.date)) return unknown;
        const parts = Object.fromEntries(eastern.formatToParts(new Date(event.date)).map(p => [p.type, p.value]));
        if (parts.year + parts.month + parts.day !== day) return unknown;
        seen.add(game);
        if (event.season.type === 1) continue;
        if (status?.completed === false && ['pre', 'in'].includes(status.state) && status.name !== 'STATUS_FINAL') continue;
        if (status?.completed !== true || status.state !== 'post' || status.name !== 'STATUS_FINAL') return unknown;
        const clubs = match.competitors;
        if (!Array.isArray(clubs) || clubs.length !== 2 || clubs.some(c => !id(c?.id) || !id(c.team?.id)
            || String(c.id) !== String(c.team.id))) return unknown;
        const home = clubs.find(c => c.homeAway === 'home'), away = clubs.find(c => c.homeAway === 'away');
        if (!home || !away || String(home.id) === String(away.id)) return unknown;
        if (!franchise(home.id) || !franchise(away.id)) continue;
        finals++;
        const row = schedule.get(game);
        if (row && (row.season_type_id !== event.season.type || String(row.home_id) !== String(home.id)
            || String(row.away_id) !== String(away.id))) {
            conflicts.push({ game, schedule: 'identity mismatch' });
        } else if (!row?.completed) {
            // Check the raw file against ESPN even before the schedule catches
            // up. A schedule gap has no credit denominator or missingSides.
            const scheduleState = row ? 'not final' : 'missing';
            conflicts.push({ game, schedule: scheduleState });
            scheduleGaps.push({ game, season, type: event.season.type, home: String(home.id),
                away: String(away.id), schedule: scheduleState });
        }
    }
    return finals ? { review: { day, status: conflicts.length ? 'fail' : 'pass', finals, conflicts }, scheduleGaps } : unknown;
}

// Only the operator monitor incurs the extra metadata reads. Retry a moving
// snapshot once and withhold mixed counts if ingestion is still running.
/** @param {{day: string, events: unknown} | undefined} [scoreboard] Public finals for one Eastern date. */
export async function monitorUsage(api, season, getJson, scoreboard) {
    async function version() {
        const meta = await getJson(api + 'meta');
        if (meta.status !== 200) return null;
        const stamps = ['adv_player_usage', 'usage_players', 'espn_schedule']
            .map(name => meta.body?.datasets?.['nfl.' + name]);
        return stamps.every(s => typeof s === 'string' && Number.isFinite(Date.parse(s))) ? stamps.join('/') : null;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
        const before = await version();
        const gaps = [];
        const differences = [];
        let schedule;
        const result = await checkUsage(api, season, getJson, (game, details) => gaps.push({ game, ...details }),
            rows => { schedule = rows; }, side => differences.push(side));
        const after = await version();
        if (!before || !after) return { result: { ...result, status: 'fail', metadata: 'unavailable' }, gaps: [] };
        if (before === after) {
            const audit = scoreboard ? reviewDay(season, schedule, scoreboard) : undefined;
            return audit ? { result, gaps, differences, review: audit.review, scheduleGaps: audit.scheduleGaps }
                : { result, gaps, differences };
        }
    }
    return { result: { status: 'fail', reason: 'ingest changed during comparison' }, gaps: [] };
}
