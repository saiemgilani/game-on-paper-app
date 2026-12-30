// The Data API reads behind the NFL Next Gen Stats boards (utils/ngs.ts, 'nfl-ngs'). Strict: a failed read throws, so the
// page can tell an outage from an empty board and keep the outage out of the cache.
import { retrieveRows } from './sdv';
import type { TableCheck } from './sdv/response';
import { PUBLICATION_RETRY_SECONDS } from './sdv/publication';
import { nflRegularSeasonWeeks } from '../utils/league';
import { isGsisId } from '../utils/players';
import type { NgsBoard } from '../utils/ngs';

const TTL = 60 * 60 * 6;
const BOARD_LIMIT = 500;
const WEEK_LIMIT = 5000;

// A nonempty preseason feed still has nothing to show on the board or in the week selector.
const eligible = (row: Record<string, unknown>) => row.season_type === 'REG' || row.season_type === 'POST';
export const ngsTTL = ({ data }: { data: Record<string, unknown>[] }) =>
    data.some(eligible) ? TTL : PUBLICATION_RETRY_SECONDS;

const countOrNull = (n: unknown): n is number | null =>
    n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);

// Rushing over expectation is a fraction on the wire. The other shares
// below already use percentage points. Air-yard shares can be negative.
const shareOrNull = (n: unknown, max = 100): n is number | null => n === null || (typeof n === 'number' && n >= 0 && n <= max);

function validVolume(slug: NgsBoard['slug'], row: Record<string, unknown>): boolean {
    if (slug === 'passing') return countOrNull(row.attempts)
        && shareOrNull(row.expected_completion_percentage) && shareOrNull(row.aggressiveness);
    if (slug === 'rushing') return countOrNull(row.rush_attempts)
        && shareOrNull(row.rush_pct_over_expected, 1) && shareOrNull(row.percent_attempts_gte_eight_defenders);
    const { targets, receptions, catch_percentage: pct } = row;
    if (!countOrNull(targets) || !countOrNull(receptions)) return false;
    if (!shareOrNull(pct)) return false;
    if (targets === null || receptions === null) return true;
    if (receptions > targets) return false;
    // Allow rounding to the board's one decimal place, but never accept
    // a fraction as a percentage when the counts contradict it.
    return pct === null || (targets === 0 ? pct === 0 : Math.abs(pct * 10 - 1000 * receptions / targets) <= 0.5);
}

// Week zero is the free regular-season aggregate. Enforce the requested
// boundary before caching, even when the API accepts but ignores a filter.
// Preseason shares week numbers with regular games and is dropped by ngsRows.
export function ngsBoardCheck(board: NgsBoard, season: number, week: number | null): TableCheck {
    const regular = nflRegularSeasonWeeks(season);
    const type = week !== null && week > regular ? 'POST' : 'REG';
    return ({ data, count, next }) => {
        if (week !== null && (!Number.isInteger(week) || week < 1 || week > regular + 4)) return false;
        if (next !== null || count !== data.length || data.length >= BOARD_LIMIT) return false;
        const seen = new Set<string>();
        for (const row of data) {
            if (row.season !== season || row.week !== (week ?? 0)) return false;
            // The same player can appear in both PRE and REG for a week number.
            if (week !== null && type === 'REG' && row.season_type === 'PRE') continue;
            if (row.season_type !== type || typeof row.player_gsis_id !== 'string' || !isGsisId(row.player_gsis_id)) return false;
            // A valid week can still be the wrong board. Missing metrics may
            // be null, but a dropped column would silently change the ranks.
            if (!board.columns.every(({ key }) => row[key] === null || Number.isFinite(row[key]))) return false;
            if (!validVolume(board.slug, row)) return false;
            if (board.slug === 'passing') {
                const { expected_completion_percentage: expected, completion_percentage_above_expectation: over } = row;
                // The two displayed columns reconstruct the actual completion
                // percentage. Allow floating point noise at 0 and 100.
                if (typeof expected === 'number' && typeof over === 'number'
                    && (expected + over < -1e-10 || expected + over > 100 + 1e-10)) return false;
            }
            // ngsRows resolves both zero-padded and numeric IDs to the same team.
            const team = typeof row.team_id === 'string' && /^\d+$/.test(row.team_id) ? Number(row.team_id) : row.team_id;
            if (typeof team !== 'number' || !Number.isSafeInteger(team) || team <= 0) return false;
            // A player can change teams in a season, not within a single
            // regular week or postseason round. PRE rows were removed above.
            const key = week === null ? row.player_gsis_id + ':' + team : row.player_gsis_id;
            if (seen.has(key)) return false;
            seen.add(key);
        }
        return true;
    };
}

/** A board's rows: the season's (week 0, regular season) or one week's (preseason rows are dropped by utils/ngs.ts ngsRows). */
export function retrieveNgsRows(board: NgsBoard, season: number, week: number | null): Promise<Record<string, any>[]> {
    const select = ['season', 'week', 'season_type', 'team_id', 'player_gsis_id', 'player_display_name', 'player_position', ...board.columns.map((c) => c.key)].join(',');
    const query: Record<string, string> = week === null
        ? { season: String(season), week: '0', season_type: 'REG', select, limit: String(BOARD_LIMIT) }
        : { season: String(season), week: String(week), select, limit: String(BOARD_LIMIT) };
    return retrieveRows<Record<string, any>>('nfl', board.table, query, ngsTTL, true, ngsBoardCheck(board, season, week));
}

/** Many players can share a week. A truncated or mixed-season index cannot establish which weeks are available. */
export function ngsWeeksCheck(season: number): TableCheck {
    const regular = nflRegularSeasonWeeks(season);
    return ({ data, count, next }) => next === null && count === data.length && data.length < WEEK_LIMIT
        && data.every(r => r.season === season && typeof r.week === 'number' && Number.isSafeInteger(r.week)
            && r.week >= 1 && r.week <= regular + 4
            && (r.week > regular ? r.season_type === 'POST' : r.season_type === 'REG' || r.season_type === 'PRE'));
}

/** The weeks a board has rows for in a season, regular season and postseason, in order. */
export async function retrieveNgsWeeks(board: NgsBoard, season: number): Promise<number[]> {
    const rows = await retrieveRows<{ week: number; season_type: string }>('nfl', board.table,
        { season: String(season), week__gte: '1', select: 'season,week,season_type', limit: String(WEEK_LIMIT) },
        ngsTTL, true, ngsWeeksCheck(season));
    return [...new Set(rows.filter(eligible).map((r) => r.week))].sort((a, b) => a - b);
}

const TEAM_LIMIT = 100;
// An ambiguous lookup would silently attach the last team's link to a player.
// Leave teams without an NFLverse mapping out of this secondary index.
export const ngsTeamsCheck: TableCheck = ({ data, count, next }) => {
    if (next !== null || count !== data.length || data.length >= TEAM_LIMIT) return false;
    const espn = new Set<number>(), nflverse = new Set<number>();
    for (const row of data) {
        if (row.nflverse_team_id === null) continue;
        const { team_id: team, nflverse_team_id: id, abbreviation } = row;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || nflverse.has(id)
            || typeof team !== 'number' || !Number.isSafeInteger(team) || team <= 0 || espn.has(team)
            || typeof abbreviation !== 'string' || !abbreviation.trim()) return false;
        espn.add(team);
        nflverse.add(id);
    }
    return espn.size > 0;
};

/** nfl.team_info by its nflverse_team_id (NGS's team_id, zero-padded): the abbreviation and the ESPN id the team pages use. */
export async function retrieveNgsTeams(): Promise<Map<number, { abbr: string; espnId: string }>> {
    const rows = await retrieveRows<{ team_id: number; abbreviation: string; nflverse_team_id: number | null }>('nfl', 'team_info',
        { select: 'team_id,abbreviation,nflverse_team_id', limit: String(TEAM_LIMIT) }, 60 * 60 * 24 * 7, true, ngsTeamsCheck);
    return new Map(rows.filter((t) => t.nflverse_team_id != null).map((t) => [Number(t.nflverse_team_id), { abbr: t.abbreviation, espnId: String(t.team_id) }]));
}
