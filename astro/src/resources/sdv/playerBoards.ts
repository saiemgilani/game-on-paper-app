import { URLSearchParams } from 'node:url';
import { ALL_TIME_MIN_SAMPLE, ALL_TIME_PLAYER_LIMIT, playerMetricsFor } from '../../utils/constants';
import { LEAGUES, type League, leagueSource } from '../../utils/league';
import { isSeasonRowId, playerBoardSort } from '../../utils/players';
import { statSearchQuery } from '../../utils/statSearch';
import type { TableCheck } from './response';
import { requestTable, retrieveRowsFrom, type SdvPin } from './transport';
import type { SDVPlayerSummary } from './summaries';
import type { SummaryType } from './seasonSummaries';

// Apply the same qualification rules to the request and the response.
function allTimeQualification(category: string, metric: string) {
    const rank = (playerBoardSort(category, metric, false, true).ranked ? metric : 'TEPA') + '_rank';
    const floor = playerMetricsFor(category, false, true)?.[metric]?.rate ? ALL_TIME_MIN_SAMPLE[category] : undefined;
    return { rank, floor };
}

/**
 * The query behind the all-time player boards: one read of a season player table
 * with NO season filter, the top 100 rows by `metric`, each qualified in its own
 * season (`<metric>_rank__gte=1`; the producer leaves a non-qualifier's ranks null).
 * A counting metric (dropbacks, carries, catches, targets) has no `_rank` column,
 * so its qualifier is the board's default ranked column, `TEPA_rank`.
 * Seasons before the league's first site season are left out (the NFL tables hold
 * qualified rows from 1999, the site's NFL seasons start in 2002): their season and
 * team links would land on pages the site does not serve, and they would take top-100 places.
 * A rate metric also needs ALL_TIME_MIN_SAMPLE in the season (`dropbacks__gte=150` etc.).
 * The box-score metrics are always known here: the route offers one only with 'player-box-columns' on (prepareAllTime).
 */
export function allTimePlayerQuery(category: string, metric: string, league: League = 'cfb'): URLSearchParams {
    const { rank, floor } = allTimeQualification(category, metric);
    const q = new URLSearchParams({ order: `-${metric}`, [`${rank}__gte`]: '1', season__gte: String(LEAGUES[league].seasons[0]), limit: String(ALL_TIME_PLAYER_LIMIT) });
    if (floor) q.set(`${floor.column}__gte`, String(floor.min));
    return q;
}

// A full top-100 page can have a continuation. A short page that declares
// more rows would understate the board and its guest cut for three days.
function allTimePage(league: League, category: string, metric: string): TableCheck {
    const { rank, floor } = allTimeQualification(category, metric);
    return ({ data, count, next }) => {
        if (data.length === 0 || data.length > ALL_TIME_PLAYER_LIMIT
            || (count !== undefined && count !== data.length)
            || (data.length < ALL_TIME_PLAYER_LIMIT && next != null)) return false;
        const seen = new Set<string>();
        let previous = Infinity;
        for (const row of data) {
            const { season, player_id: player, team_id: team } = row;
            const value = row[metric], place = row[rank];
            if (typeof value !== 'number' || !Number.isFinite(value) || value > previous
                || typeof place !== 'number' || !Number.isFinite(place) || place < 1) return false;
            previous = value;
            if (floor) {
                const volume = row[floor.column];
                if (typeof volume !== 'number' || !Number.isSafeInteger(volume) || volume < floor.min) return false;
            }
            if (typeof season !== 'number' || !LEAGUES[league].seasons.includes(season)
                || !(typeof player === 'string' ? player.trim() : Number.isSafeInteger(player))) return false;
            // A player can rank in multiple seasons, or play for two clubs.
            // Use the season table's ID rules, including team plays and
            // placeholder GSIS keys, and compare clubs by numeric identity.
            if (!isSeasonRowId(player, league)) return false;
            const club = typeof team === 'string' && /^\d+$/.test(team) ? Number(team) : team;
            if (typeof club !== 'number' || !Number.isSafeInteger(club) || club <= 0) return false;
            const key = season + '/' + player + '/' + club;
            if (seen.has(key)) return false;
            seen.add(key);
        }
        return true;
    };
}

/** A cold all-time read sorts the whole table; past this the page says the board is unavailable instead of hanging. */
export const ALL_TIME_TIMEOUT_MS = 20_000;

/**
 * The top qualified player-seasons across every season (S17). `null` when the read
 * failed, timed out or answered without a `data` array, so the page can say the board
 * is unavailable rather than show an empty table as the truth.
 */
export async function retrieveAllTimePlayerSeasons({ category, metric, league = 'cfb', pin }:
    { category: SummaryType; metric: string; league?: League; pin?: SdvPin }): Promise<SDVPlayerSummary[] | null> {
    if (!LEAGUES[league].sdvEnabled) return [];
    try {
        // cached 3 days like the season boards: the read sorts the whole table
        const content = await requestTable<SDVPlayerSummary>(category, {
            source: leagueSource(league), query: allTimePlayerQuery(category, metric, league),
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: ALL_TIME_TIMEOUT_MS, pin,
            checkTable: allTimePage(league, category, metric),
        });
        return content.data;
    } catch (err) {
        console.error(`ERROR while loading all-time ${league} ${category} by ${metric} from SDV: ${err}`);
        return null;
    }
}

/** A row of sdv-db F11 `{league}.player_seasons_wide`: box-score season totals (CFB all games, NFL regular season). */
export interface SDVPlayerSeasonWide {
    season: number
    player_id: string | number
    espn_id: string | null
    player_name: string
    team_id: number | null
    team_abbr: string | null
    games: number | null
    [stat: string]: string | number | null
}

/** The read answers in well under a second (2026-11-02); past this the page says the search is unavailable. */
export const STAT_SEARCH_TIMEOUT_MS = 10_000;

/**
 * Player-seasons meeting every threshold (S15). `null` when the read failed or timed out,
 * so the page can say so instead of showing "no seasons" as the truth.
 */
export async function retrievePlayerSeasonsWide({ filters, league = 'cfb' }: { filters: Record<string, number>; league?: League }): Promise<SDVPlayerSeasonWide[] | null> {
    try {
        return await retrieveRowsFrom<SDVPlayerSeasonWide>(leagueSource(league), 'player_seasons_wide', statSearchQuery(filters), 60 * 60 * 24, true, STAT_SEARCH_TIMEOUT_MS);
    } catch (err) {
        console.error(`ERROR while searching ${league} player_seasons_wide: ${err}`);
        return null;
    }
}

// The largest ranked table is CFB receiving (744 rows in 2025, 538 in 2024); the
// reader throws rather than truncate if a season ever passes this.
const RANKED_ROWS_LIMIT = '2000';

/**
 * Every RANKED row of one season leaderboard table, with only the columns a
 * nearby-rank list reads. `<first metric>_rank__gte=1` drops the non-qualifiers
 * (the producer leaves their ranks null). The URL is the same for every page of
 * that season, so it is one KV entry however many pages read it. Strict: a
 * failed read throws, so the page says the section failed instead of showing
 * an empty list as the truth. Cached 1 day, matching the player season rows
 * (`retrievePlayerSeasons`) it is read alongside.
 */
export async function retrieveRankedRows({ table, season, metrics, idColumns, league = 'cfb' }:
    { table: string; season: number; metrics: string[]; idColumns: string[]; league?: League }): Promise<Record<string, any>[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    const select = [...new Set([...idColumns, 'season', ...metrics, ...metrics.map((m) => `${m}_rank`)])].join(',');
    const query = new URLSearchParams({ season: String(season), select, [`${metrics[0]}_rank__gte`]: '1', order: `${metrics[0]}_rank`, limit: RANKED_ROWS_LIMIT });
    const content = await requestTable(table, { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24, strict: true });
    // A truncated page would silently drop players ranked past the cut.
    if (content.next) throw new Error(`ranked rows: ${league}/${table} ${season} has more than ${RANKED_ROWS_LIMIT} ranked rows`);
    return content.data;
}
