// Release checks only. Seven controls pin values from the producer captures in
// test/fixtures. The remaining five verify a season and shape, not player parity.
import { OUTLOOK_COLUMNS } from '../../src/utils/preseasonBoard.ts';
import { RANK_VIEWS } from '../../src/utils/playerRanks.ts';

const rankColumns = ['athlete_id', 'team_id', 'games', 'minutes', 'min_minutes',
    ...RANK_VIEWS.game.stats.flatMap(({ key }) => [key, key + '_rank'])].join(',');
const boxCounts = ['points', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf'];
const splitColumns = ['team_id', 'player_id', 'family', 'split', 'period', 'seconds', ...boxCounts].join(',');

function* controls() {
    for (const league of ['mbb', 'wbb']) {
        yield {
            source: league + '/ncaa_tournament_games', season: 2026, filter: { teams_left: 2 },
            columns: 'game_id,winner_id,loser_id,winner_score,loser_score,no_contest,bracket_slot',
            expected: league === 'mbb'
                ? { game_id: 401856600, winner_id: 130, loser_id: 41, winner_score: 69, loser_score: 63, no_contest: false, bracket_slot: 1 }
                : { game_id: 401856590, winner_id: 26, loser_id: 2579, winner_score: 79, loser_score: 51, no_contest: false, bracket_slot: 1 },
        };
        yield {
            source: league + '/preseason_outlook', season: 2026, filter: league === 'mbb' ? { team_id: 248 } : {},
            columns: OUTLOOK_COLUMNS,
            expected: league === 'mbb' ? { rating_rank: 1, games: 31 } : null,
            valid: r => id(r.team_id) && Number.isFinite(r.rating) && validRank(r.rating_rank)
                && Number.isSafeInteger(r.games) && r.games > 0 && Number.isFinite(r.proj_wins) && r.proj_wins >= 0
                && Number.isFinite(r.proj_losses) && r.proj_losses >= 0,
        };
    }
    for (const league of ['nba', 'wnba', 'mbb', 'wbb']) {
        const athlete = { nba: 3945274, mbb: 5142718 }[league];
        yield {
            source: league + '/player_season_ranks', season: 2026,
            filter: { qualified: true, ...(athlete && { athlete_id: athlete }) }, columns: rankColumns,
            expected: athlete ? { pts_pg_rank: 1, games: league === 'nba' ? 64 : 35 } : null,
            valid: r => id(r.athlete_id) && Number.isSafeInteger(r.games) && r.games > 0
                && Number.isFinite(r.pts_pg) && r.pts_pg >= 0 && validRank(r.pts_pg_rank),
        };
        const game = { nba: { game_id: '0052400101', player_id: 1627747 }, mbb: { game_id: '6456375', player_id: '10241401' } }[league];
        yield {
            source: ((league === 'nba' || league === 'wnba') ? league + '_stats' : league) + '/game_player_box_splits',
            season: league === 'nba' ? 2025 : 2026,
            filter: { ...game, family: 'period', period: 1 }, columns: 'game_id,' + splitColumns,
            expected: game ? { team_id: league === 'nba' ? 1610612737 : 87, points: 2, seconds: league === 'nba' ? 414 : 866 } : null,
            valid: r => id(r.game_id) && id(r.team_id) && id(r.player_id) && r.split === 'p1'
                && Number.isFinite(r.seconds) && r.seconds >= 0
                && boxCounts.every(key => Number.isSafeInteger(r[key]) && r[key] >= 0),
        };
    }
}

// Both feeds use attach_ranks with average ties. The mean of consecutive
// ordinal positions is an integer or a half, never e.g. 2.25.
function validRank(value) {
    return Number.isFinite(value) && value >= 1 && Number.isSafeInteger(2 * value);
}

function id(value) {
    return (typeof value === 'string' && /^\d+$/.test(value) && /[1-9]/.test(value))
        || (Number.isSafeInteger(value) && value > 0);
}

function matches(row, fields) {
    return Object.entries(fields).every(([key, value]) => row[key] === value ||
        (key.endsWith('_id') && id(row[key]) && String(row[key]) === String(value)));
}

function state(page, control, selected) {
    const { source, season, filter, expected, valid } = control;
    if (page?.status === 404 && page.body?.detail === 'unknown table ' + source.replace('/', '.')) return 'missing';
    // Both the generic SDV QueryResponse and the generated routes serialize
    // next explicitly. A plain limit query has next: null. A missing field
    // cannot establish the expected response contract.
    const { data, count, next } = page?.body ?? {};
    if (page?.status !== 200 || !Array.isArray(data) || count !== data.length || next !== null) return 'unavailable';
    if (!count) return 'missing';
    if (count !== 1) return 'mismatch';
    const [row] = data;
    if (!selected.every(key => Object.hasOwn(row ?? {}, key))) return 'unavailable';
    if (!matches(row, { season, ...filter }) || (expected && !matches(row, expected))) return 'mismatch';
    if (valid && !valid(row)) return 'unavailable';
    return 'present';
}

// An empty period in one captured play-in game does not establish a season
// outage. Widen by one dimension at a time. Never substitute a nearby row
// for the exact control, even when the wider read succeeds.
async function splitCoverage(get, { source, season, filter }) {
    const game = { season, game_id: filter.game_id };
    const period = { ...game, family: filter.family, period: filter.period };
    for (const [fields, check] of [[period, 'player-coverage'], [game, 'period-coverage'], [{ season }, 'game-coverage']]) {
        const select = Object.keys(fields);
        const query = new URLSearchParams({ ...fields, select: select.join(','), limit: '1' });
        let page;
        try { page = await get(source + '?' + query); } catch { return { coverage: 'verify-response' }; }
        const { count, data, next } = page?.body ?? {};
        if (page?.status !== 200 || !Array.isArray(data) || count !== data.length || next !== null || count > 1)
            return { coverage: 'verify-response' };
        if (count) return { coverage: data[0] && matches(data[0], fields) ? check : 'verify-response' };
    }
    // A newer season in the same table distinguishes an archive gap
    // from a route with no usable rows. It cannot satisfy the control.
    const gap = { coverage: 'season-coverage' };
    try {
        const latest = await get(source + '?select=season&order=-season&limit=1');
        const { data, count, next } = latest?.body ?? {};
        const year = data?.[0]?.season;
        if (latest?.status === 200 && count === 1 && Array.isArray(data) && data.length === 1 && next === null
            && Number.isSafeInteger(year) && year > season && year <= 2100)
            return { ...gap, newerSeason: year };
    } catch { /* Retain the verified season gap. */ }
    return gap;
}

export async function basketballSources(get) {
    const results = [];
    // One request at a time alongside the other qualification checks. A failed
    // league must not suppress the next league or leak a server error body.
    for (const control of controls()) {
        const { source, season, filter, columns, expected } = control;
        const selected = [...new Set(['season', ...Object.keys(filter), ...columns.split(',')])];
        const query = new URLSearchParams({ season, ...filter, select: selected.join(','), limit: expected ? '2' : '1' });
        let page;
        try { page = await get(source + '?' + query); } catch { page = null; }
        const result = state(page, control, selected);
        const coverage = source === 'nba_stats/game_player_box_splits' && result === 'missing' && page?.status === 200
            ? await splitCoverage(get, control) : null;
        results.push({ source, season, control: expected ? 'capture' : 'sample',
            state: result, http: page?.status ?? null, ...coverage });
    }
    return results;
}
