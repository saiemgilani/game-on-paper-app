/**
 * Page-side step of the season leaderboards (`/year/[year]/teams[/category]`,
 * `/year/[year]/players[/category]`, `/year/[year]/coaches[/board]`,
 * `/coaches[/board]`): the league, the category check and the current-season
 * redirect. Both leagues' pages call these and render the shared leaderboard
 * components.
 */
import type { AstroGlobal } from 'astro';
import { CFB_FLAGGED_TEAM_CATEGORIES, CURRENT_YEAR, NFL_FLAGGED_TEAM_CATEGORIES, METRIC_YEAR, SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_SITE_RANKED_COLUMNS, SDV_TEAM_UNRANKED_COLUMNS, playerMetricsFor, sortableMetrics, teamBoardColumns, teamCategoryFirstSeason } from '../utils/constants';
import { leaguePath, teamCategoriesFor, type League } from '../utils/league';
import { modifyMetricForCategory } from '../utils/misc';
import { isFeatureEnabled } from '../utils/features';
import { PLAYER_MAIN_COLUMNS, TEAM_MAIN_COLUMNS, playerSectionLocked } from '../utils/plus';
import { parseClass, type PlayerClass } from '../utils/classFilter';
import { retrieveClassIds } from '../resources/playerClass';
import { ROSTER_DETAIL_FIRST_SEASON } from '../utils/depthChart';
import { retrieveWeek, retrieveWeeks, WEEKLY_CATEGORIES, WEEKLY_FLAG, type WeekRead, type WeeklyCategory } from '../resources/weeklyLeaders';
import { uncacheable } from './player';
import { retrieveCfbFourthDowns, retrieveCoachAllSeasons, retrieveDefenseVsPosition, retrieveDeservedWins, retrieveDriveEfficiency, retrieveLeagueAverages, retrievePlayerSummaries, retrieveSeasonConferences, retrieveSpecialTeamsBoard, retrieveTeamSummaries, retrieveUsageLeaders, sdvIngestStamp, sdvPin, type SDVLeagueAverage, type SdvPin, type SDVPlayerSummary, type SDVTeamSummary, type SummaryType } from '../resources/sdv';
import { filterQueries, isFiltered, keepRow, mergeBoard, parseBoardFilter, type BoardFilter, type ConferenceOption } from '../utils/conferenceFilter';
import { playerBoardSort } from '../utils/players';
import { PLAYER_LEADERBOARD_CATEGORIES } from '../utils/seo';
import { USAGE, USAGE_FIRST_SEASON, usageSort, type UsageRow } from '../utils/usageBoard';
import { COACH_BOARDS, COACH_MIN_PLAYS, COACH_SEASON_VIEW_CURRENT, COACH_VIEW_SEASONS, DEFAULT_COACH_BOARD, coachBoardColumns, coachBoardSlugs, coachColumnSources, parseCoachDir, resolveCoachSort, type CoachRow, type CoachSortDir } from '../utils/coaches';

interface LeaderboardParams {
    season: number;
    category?: string;
    metric?: string;
}

export type LeaderboardPrep = { redirect: string } | { notFound: true } | LeaderboardParams;

// a four-digit year or nothing: `2025junk` / `abc` would otherwise reach the
// season tables as NaN and render an empty page as HTTP 200
function seasonOf(Astro: AstroGlobal): number | null {
    const y = Astro.params.year;
    if (y === undefined) return METRIC_YEAR;
    return /^\d{4}$/.test(y) ? parseInt(y) : null;
}

// /year/[year]/teams and /year/[year]/players: the current season redirects to
// the last completed one (there is no in-progress season table yet).
export function prepareLeaderboard(Astro: AstroGlobal, league: League, kind: 'teams' | 'players'): LeaderboardPrep {
    Astro.locals.league = league;
    const season = seasonOf(Astro);
    if (season === null) return { notFound: true };
    if (season === CURRENT_YEAR && METRIC_YEAR != CURRENT_YEAR) {
        return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/${kind}`) };
    }
    return { season };
}

// CFBE-1g: a team category behind a preview flag. It stays out of teamCategoriesFor, which also decides every
// team_summaries select (resources/sdv.ts teamSummaryColumns), so a viewer without the flag gets today's reads.
export const DRIVE_EFFICIENCY = 'drive-efficiency';
export const DESERVED_WINS = 'deserved-wins'; // CFBE-5g
// TFD-2g: the defense-vs-position board, its rows read from cfb.defense_vs_position
export const DEFENSE_VS_POSITION = 'position-defense';
// The NFL Plus boards (owner 2026-12-06): published nfl.team_summaries columns behind their own flags
export const TURNOVER_LUCK = 'turnover-luck';
export const SITUATIONAL = 'situational';
// The college boards on NFL slugs (Q4, owner 2026-12-10): Situational (a Plus board) and Fourth Downs, behind 'cfb-situational'
// and 'cfb-fourth-downs'. The college Fourth Downs board reads cfb.team_tendencies (resources/sdv.ts retrieveCfbFourthDowns)
export const FOURTH_DOWNS = 'fourth-downs';
// S10: fumble recoveries and opponents' field goals, public for both leagues (college under 'cfb-luck'), read from team_summaries
export const LUCK = 'luck';
// ACC-2026-0493: every team's special teams by phase, both leagues, its rows read from special_teams_phase
export const SPECIAL_TEAMS = 'special-teams';
/** A league's flagged team categories, [slug, flag]; none for a league without any. */
function flaggedTeamCategoryFlags(league: League): readonly (readonly [string, string])[] {
    return league === 'cfb' ? CFB_FLAGGED_TEAM_CATEGORIES : league === 'nfl' ? NFL_FLAGGED_TEAM_CATEGORIES : [];
}
export function flaggedTeamCategories(league: League, locals: AstroGlobal['locals']): string[] {
    return flaggedTeamCategoryFlags(league).filter(([, flag]) => isFeatureEnabled(flag, locals)).map(([c]) => c);
}
/** G25: the unranked columns this viewer may sort by, ranked on the page ('deserved-wins-sort'); none with it off. */
export function siteRankedColumns(locals: AstroGlobal['locals']): string[] {
    return isFeatureEnabled('deserved-wins-sort', locals) ? SDV_TEAM_SITE_RANKED_COLUMNS : [];
}

// An unknown category (/teams/offense, /teams/bogus) rendered as HTTP 200 with a
// 0-byte body -- indexable as a thin page and a crawl-budget sink. Measured
// 2026-08-29. A route that has nothing is a 404. The team category list is per
// league: the nfl carries rbsdm-style extras the college grid does not have.
export function prepareTeamCategory(Astro: AstroGlobal, league: League): LeaderboardPrep {
    Astro.locals.league = league;
    const { category } = Astro.params;
    if (!category || !teamCategoriesFor(league).concat(flaggedTeamCategories(league, Astro.locals)).includes(category)) {
        return { notFound: true };
    }
    const season = seasonOf(Astro);
    if (season === null) return { notFound: true };
    // before the producer's floor the board would be empty
    const first = teamCategoryFirstSeason(category, league);
    if (first !== undefined && season < first) return { notFound: true };
    if (season === CURRENT_YEAR && METRIC_YEAR != CURRENT_YEAR) {
        return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/teams/${category}`) };
    }
    // a column of THIS category without a producer rank is shown but never the sort: ?sort=deserved_wins on the
    // deserved-wins board falls back to the default; so does a column of the category the league's board does not
    // carry (fei_* on the NFL drive board, an NFL column on the college fourth-down board). Any other ?sort= is kept.
    // With 'deserved-wins-sort', Wins and Deserved Wins the site ranks itself (siteRankedColumns), so they keep their ?sort=
    const sort = Astro.url.searchParams.get("sort");
    // so does one the league does not publish (?sort=fei_net on the NFL drive board, constants.ts teamBoardColumns)
    const own = teamBoardColumns(category, league) ?? {};
    const unranked = !!sort && (Object.hasOwn(own, sort) ? SDV_TEAM_UNRANKED_COLUMNS.includes(sort) && !siteRankedColumns(Astro.locals).includes(sort) : Object.hasOwn(SDV_TEAM_METRIC_CATEGORIES[category] ?? {}, sort));
    // without Plus once it launched a main board sorts by its main columns alone
    const main = playerSectionLocked(Astro.locals) ? TEAM_MAIN_COLUMNS[category] : undefined;
    const metric = sort && !unranked && (!main || main.includes(sort)) ? sort : modifyMetricForCategory(category, "net_adj_epa", league);
    return { season, category, metric };
}

/**
 * The team boards with reads of their own (drive efficiency, deserved wins, position defense, special teams in both leagues; college fourth downs): read here, in
 * the page's frontmatter, because a failed or empty read must mark the response uncacheable (owner, #639) and a
 * component's frontmatter runs after the response's headers are built. `rows` is null when the read failed. Undefined
 * for every other board (TeamLeaderboardPage reads those itself), or when the viewer cannot see the board.
 */
export interface TeamBoardRead { rows: SDVTeamSummary[] | null; pin: SdvPin | undefined }
export async function prepareTeamBoardRead(Astro: AstroGlobal, league: League, season: number, category: string): Promise<TeamBoardRead | undefined> {
    const fourth = league === 'cfb' && category === FOURTH_DOWNS;
    if (!(fourth || [DRIVE_EFFICIENCY, DESERVED_WINS, DEFENSE_VS_POSITION, SPECIAL_TEAMS].includes(category)) || !flaggedTeamCategories(league, Astro.locals).includes(category)) return undefined;
    const dvp = category === DEFENSE_VS_POSITION;
    // each board's stamp is its own table's: cfb.team_tendencies for the college fourth-down board
    const pin = sdvPin(await sdvIngestStamp(league, dvp ? 'defense_vs_position' : fourth ? 'team_tendencies' : category === SPECIAL_TEAMS ? 'special_teams_phase' : 'team_summaries'));
    const read = fourth ? (s: number, p?: SdvPin) => retrieveCfbFourthDowns(s, p)
        : dvp ? retrieveDefenseVsPosition : category === SPECIAL_TEAMS ? retrieveSpecialTeamsBoard : category === DRIVE_EFFICIENCY ? retrieveDriveEfficiency : retrieveDeservedWins;
    const rows = await read(season, pin, league).catch((e: unknown) => {
        console.error(`ERROR while loading the ${league} ${season} ${category} board: ${e}`);
        return null;
    });
    if (!rows?.length) uncacheable(Astro);
    return { rows, pin };
}

/**
 * 'leaderboards-v2': a team_summaries board's rows (every team board without a read of its own above), with the ingest stamp
 * they were read under and `sample`, the `<metric>_n` column behind its Plays column.
 *
 * The producer publishes `<metric>_n` for every offensive and defensive column but the opponent-adjusted ratings, and for no
 * margin (test/leaderboardsV2.render.test.ts checks the real rows). A column the read asks for that does not exist fails the
 * whole read, so it is asked for only where it is published, and only for one of the board's own columns (never
 * ?sort=<anything>). One the producer no longer publishes fails the read (a 400, which also clears the pin): the board
 * reads again without it, and has no Plays column. The retry decides the pin. Any empty first read is retried, so a board
 * with no rows yet reads twice (one cached KV miss more) and a stalled read waits twice.
 */
export interface TeamRowsRead { rows: SDVTeamSummary[]; pin: SdvPin | undefined; sample?: string }
export async function readTeamRows(league: League, season: number, category: string, metric: string): Promise<TeamRowsRead> {
    const pin = sdvPin(await sdvIngestStamp(league, 'team_summaries'));
    const ask = { season, category, maxLookback: season, league, ...(pin ? { pin } : {}) };
    const sample = ['offensive', 'defensive'].includes(category) && Object.hasOwn(teamBoardColumns(category, league) ?? {}, metric)
        && !metric.startsWith('adj_') ? `${metric}_n` : undefined;
    if (!sample) return { rows: await retrieveTeamSummaries(ask), pin };
    const rows = await retrieveTeamSummaries({ ...ask, extraColumns: [sample] });
    if (rows.length) return { rows, pin, sample };
    if (pin) pin.held = true;
    return { rows: await retrieveTeamSummaries(ask), pin };
}

/**
 * readTeamRows in the page's frontmatter, for the reason prepareTeamBoardRead gives above: a failed read is an empty one
 * (retrieveTeamSummaries logs it and answers []), and that blank board must not be cached. Undefined with the flag off.
 */
export async function prepareTeamRowsRead(Astro: AstroGlobal, league: League, season: number, category: string, metric: string): Promise<TeamRowsRead | undefined> {
    if (!isFeatureEnabled('leaderboards-v2', Astro.locals)) return undefined;
    const read = await readTeamRows(league, season, category, metric);
    if (!read.rows.length) uncacheable(Astro);
    return read;
}

/** TFD-5g: a season player board shows the consistency columns; the NFL's behind its own flag (N9, 'nfl-leaderboard-consistency') */
export const consistencyOn = (league: League, locals: AstroGlobal['locals']): boolean => league === 'cfb' ? isFeatureEnabled('leaderboard-consistency', locals)
    : league === 'nfl' && isFeatureEnabled('nfl-leaderboard-consistency', locals);

/**
 * A season player board's optional columns and its sort, for the read here and for the page, so the two agree. `box`: the
 * box-score columns (ACC-2026-0450, 'player-box-columns'), both leagues. With them on, an address naming a sort the board does
 * not have opens the default one: a rate worked out on the page (the API cannot order by it), or another category's column,
 * which the category menu carries over (Sacks Taken, then Rushing).
 */
export function playerBoardColumns(league: League, category: string, metric: string, locals: AstroGlobal['locals']): { consistency: boolean; box: boolean; metric: string; main?: string[] } {
    // without Plus once it launched: the main columns, and no sort by another
    const main = playerSectionLocked(locals) ? PLAYER_MAIN_COLUMNS[category] : undefined;
    if (main) return { consistency: false, box: false, metric: main.includes(metric) ? metric : main[0], main };
    const consistency = consistencyOn(league, locals);
    const box = (league === 'cfb' || league === 'nfl') && isFeatureEnabled('player-box-columns', locals);
    const known = !box || Object.hasOwn(sortableMetrics(playerMetricsFor(category, consistency, box) ?? {}), metric);
    return { consistency, box, metric: known ? metric : 'TEPA' };
}

/**
 * ACC-2026-0092: a season player board's conference and Power / Group filter, and the options its select offers. The NFL's (N10,
 * 'nfl-leaderboard-division-filter') is AFC, NFC or a division, with no tier. `on` false: no filter for this viewer.
 */
export interface PlayerBoardFilter { on: boolean; conferences: ConferenceOption[]; filter: BoardFilter }
export async function readPlayerBoardFilter(league: League, season: number, asked: URLSearchParams, locals: AstroGlobal['locals']): Promise<PlayerBoardFilter> {
    const nfl = league === 'nfl';
    const on = nfl ? isFeatureEnabled('nfl-leaderboard-division-filter', locals) : league === 'cfb' && isFeatureEnabled('leaderboard-conference-filter', locals);
    if (!on) return { on, conferences: [], filter: {} };
    const conferences = await retrieveSeasonConferences(season, league);
    return { on, conferences, filter: parseBoardFilter(asked, conferences, !nfl) };
}

/** A season player board's top 150: under a filter, from the filter's own reads (utils/conferenceFilter.ts filterQueries) */
export async function readPlayerRows(league: League, season: number, category: string, metric: string, filter: BoardFilter, consistency: boolean, box: boolean, pin: SdvPin | undefined): Promise<SDVPlayerSummary[]> {
    const { sortBy, ranked, filters } = playerBoardSort(category, metric, consistency, box);
    const read = (q: Record<string, string> = {}) => retrievePlayerSummaries(season, category as SummaryType, null, sortBy, ranked, 150, season, league, pin, { ...q, ...filters });
    if (!isFiltered(filter)) return read();
    return mergeBoard(await Promise.all(filterQueries(filter, season).map(read)), keepRow(filter, season), sortBy, ranked, 150, (p) => `${p.player_id}-${p.team_id}`);
}

/**
 * A season player board's rows, its filter and the ingest stamp they were read under, in the page's frontmatter for the
 * reason prepareTeamBoardRead gives above: a failed read is an empty one (retrievePlayerSummaries logs it and answers []), and
 * that blank board must not be cached. Nor is a filter that came back without its options (the asked conference would be
 * ignored), or a board missing one of a filter's several reads (a failed read clears the pin). Undefined on a week's or a
 * class's board, which has a read of its own.
 */
export interface PlayerRowsRead { rows: SDVPlayerSummary[]; pin: SdvPin | undefined; board: PlayerBoardFilter }
export async function preparePlayerRowsRead(Astro: AstroGlobal, league: League, season: number, category: string, metric: string, other: { week?: WeekBoardRead; playerClass?: ClassRead } = {}): Promise<PlayerRowsRead | undefined> {
    if (other.week?.week !== undefined || other.playerClass) return undefined;
    const [stamp, board] = await Promise.all([sdvIngestStamp(league, category), readPlayerBoardFilter(league, season, Astro.url.searchParams, Astro.locals)]);
    const pin = sdvPin(stamp);
    const columns = playerBoardColumns(league, category, metric, Astro.locals);
    const rows = await readPlayerRows(league, season, category, columns.metric, board.filter, columns.consistency, columns.box, pin);
    if (!rows.length || (board.on && !board.conferences.length) || (isFiltered(board.filter) && pin?.held === false)) uncacheable(Astro);
    return { rows, pin, board };
}

/**
 * 'leaderboards-v2': a season board's league averages, read in the page's frontmatter for the reason prepareTeamBoardRead
 * gives above: a failed read renders the board without its average row, and that render must not be cached. `category` is
 * the player board's; a team board has none (its rows are all under `team_summaries`). Undefined with the flag off. The
 * page skips it for a board that shows no averages: a team board with a read of its own, a player board's week.
 */
export async function prepareAveragesRead(Astro: AstroGlobal, league: League, season: number, category?: string): Promise<SDVLeagueAverage[] | undefined> {
    if (!isFeatureEnabled('leaderboards-v2', Astro.locals)) return undefined;
    try {
        return await retrieveLeagueAverages(season, category ? { entity: 'player', category } : { entity: 'team', category: 'team_summaries' }, league);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} ${category ?? 'team'} averages: ${e}`);
        uncacheable(Astro);
        return [];
    }
}

export function preparePlayerCategory(Astro: AstroGlobal, league: League): LeaderboardPrep {
    Astro.locals.league = league;
    const { category } = Astro.params;
    // USAGE-LB: the Usage board, a category only with 'usage-leaderboard' on (a 404 with it off, as today)
    const usage = category === USAGE && usageBoardOn(league, Astro.locals);
    if (!category || !(usage || PLAYER_LEADERBOARD_CATEGORIES.includes(category))) {
        return { notFound: true };
    }
    const season = seasonOf(Astro);
    if (season === null || (usage && season < USAGE_FIRST_SEASON)) return { notFound: true };
    if (season === CURRENT_YEAR && METRIC_YEAR != CURRENT_YEAR) {
        // the Usage board keeps its ?sort= (its Season select carries it)
        return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/players/${category}`) + (usage ? Astro.url.search : '') };
    }
    const metric = usage ? usageSort(Astro.url.searchParams.get("sort")) : Astro.url.searchParams.get("sort") || "TEPA";
    return { season, category, metric };
}

/** USAGE-LB: the Usage board is a player category for this viewer (college and NFL, behind 'usage-leaderboard'). */
export function usageBoardOn(league: League, locals: AstroGlobal['locals']): boolean {
    return (league === 'cfb' || league === 'nfl') && isFeatureEnabled('usage-leaderboard', locals);
}

/**
 * USAGE-LB: the Usage board's rows, read in the page's frontmatter so a failed or empty read marks the response
 * uncacheable in time (as prepareTeamBoardRead). `rows` is null when the read failed; the page stamps the render
 * with `pin` while it held.
 */
export interface UsageRead { rows: UsageRow[] | null; pin: SdvPin | undefined }
export async function prepareUsageRead(Astro: AstroGlobal, league: League, season: number, sort: string): Promise<UsageRead> {
    // pinned to the table's ingest stamp, like the other season boards: a new ingest is a new cache key
    const pin = sdvPin(await sdvIngestStamp(league, 'usage_players'));
    const rows = await retrieveUsageLeaders(season, sort, league, 150, pin);
    if (!rows?.length) uncacheable(Astro);
    return { rows, pin };
}

interface CoachBoardParams {
    /** absent on the careers board, which pools every season */
    season?: number;
    board: string;
    metric: string;
    /** 'current' when the reader opted out of the early-season fallback (`?season_view=current`) */
    seasonView?: typeof COACH_SEASON_VIEW_CURRENT;
    /** `?dir=`, only when it names one ('coach-sort-dir'; the page ignores it with the flag off) */
    dir?: CoachSortDir;
}

export type CoachBoardPrep = { redirect: string } | { notFound: true } | CoachBoardParams;

// /year/[year]/coaches and /coaches are hubs with nothing of their own: they
// send the reader to the default board (the current season to the last
// completed one, as the team hub does).
export function prepareCoachIndex(Astro: AstroGlobal, league: League): { redirect: string } | { notFound: true } {
    Astro.locals.league = league;
    if (Astro.params.year === undefined) {
        return { redirect: leaguePath(league, `/coaches/${DEFAULT_COACH_BOARD}`) };
    }
    const season = seasonOf(Astro);
    if (season === null) return { notFound: true };
    if (season === CURRENT_YEAR && CURRENT_YEAR != METRIC_YEAR) {
        return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/coaches/${DEFAULT_COACH_BOARD}`) };
    }
    return { redirect: leaguePath(league, `/year/${season}/coaches/${DEFAULT_COACH_BOARD}`) };
}

// /year/[year]/coaches/[board]: an unknown board or a malformed year is a 404,
// the current season redirects, `?sort=` must name a column the board has.
export function prepareCoachBoard(Astro: AstroGlobal, league: League): CoachBoardPrep {
    Astro.locals.league = league;
    const { board } = Astro.params;
    // an own-key check: `in` matches inherited names, so /coaches/toString
    // would pass the guard and crash on COACH_BOARDS.toString.columns
    if (!board || !coachBoardSlugs(Astro.locals).includes(board)) {
        return { notFound: true };
    }
    const season = seasonOf(Astro);
    if (season === null) return { notFound: true };
    if (season === CURRENT_YEAR && CURRENT_YEAR != METRIC_YEAR) {
        return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/coaches/${board}`) };
    }
    const metric = resolveCoachSort(board, Astro.url.searchParams.get('sort'), league);
    const dir = parseCoachDir(Astro.url.searchParams.get('dir'));
    // the current season's sparse board, kept out of the index: the bare URL is the
    // board's page, and early in the season it shows (and canonicalises to) the last one
    if (season === CURRENT_YEAR && COACH_BOARDS[board].previousSeasonEarly && Astro.url.searchParams.get('season_view') === COACH_SEASON_VIEW_CURRENT) {
        Astro.response.headers.set('X-Robots-Tag', 'noindex');
        return { season, board, metric, seasonView: COACH_SEASON_VIEW_CURRENT, dir };
    }
    return { season, board, metric, dir };
}

// /coaches/[board]: careers pool every season, so there is no year to check.
export function prepareCoachCareers(Astro: AstroGlobal, league: League): CoachBoardPrep {
    Astro.locals.league = league;
    const { board } = Astro.params;
    // an own-key check: `in` matches inherited names, so /coaches/toString
    // would pass the guard and crash on COACH_BOARDS.toString.columns
    if (!board || !coachBoardSlugs(Astro.locals).includes(board)) {
        return { notFound: true };
    }
    const metric = resolveCoachSort(board, Astro.url.searchParams.get('sort'), league);
    const dir = parseCoachDir(Astro.url.searchParams.get('dir'));
    return { board, metric, dir };
}

/**
 * 'coach-all-time' (ACC-2026-0450): `/coaches/<board>?view=seasons` lists single coach-seasons over every year. The read runs in
 * the page's frontmatter, while the response headers are open: null is a failed read, never cached; undefined is every other view.
 */
export async function loadCoachAllSeasons(Astro: AstroGlobal, league: League, board: string): Promise<CoachRow[] | null | undefined> {
    if (Astro.url.searchParams.get('view') !== COACH_VIEW_SEASONS || COACH_BOARDS[board].notAllTime || !isFeatureEnabled('coach-all-time', Astro.locals)) return undefined;
    try {
        const columns = [...new Set(coachBoardColumns(COACH_BOARDS[board], league, true).flatMap(coachColumnSources))];
        return await retrieveCoachAllSeasons({ league, columns, minPlays: COACH_MIN_PLAYS.season });
    } catch {
        uncacheable(Astro);
        return null; // requestTendencyTable logged it
    }
}

/**
 * TFD-1 ('weekly-leaders'; the NFL's, N8, 'nfl-weekly-leaders'): a player board's ?week= read, done here in the page's frontmatter for the
 * reason prepareClassRead gives below. A degraded week board (the read failed, or the passers' sacks did not come
 * back) must be uncacheable; set from the component, the opt-out landed after the headers, and the /year/* route
 * rule cached the board for 3 days. `weeks` lists the season's weeks for the week select; `week` is set only when
 * ?week= names one of them, and `read` is null when that week's read failed. Undefined when the board has no weeks
 * (the league's flag off, a league with none, or a category with no weekly board).
 */
export interface WeekBoardRead { weeks: number[]; week?: number; read?: WeekRead | null }
export async function prepareWeekRead(Astro: AstroGlobal, league: League, season: number, category: string): Promise<WeekBoardRead | undefined> {
    const flag = WEEKLY_FLAG[league];
    if (!flag || (league !== 'cfb' && league !== 'nfl') || !isFeatureEnabled(flag, Astro.locals) || !(WEEKLY_CATEGORIES as readonly string[]).includes(category)) return undefined;
    const weeks = await retrieveWeeks(season, league);
    // an absent or empty ?week is the season board (Number(null) and Number('') are 0, a real week in some seasons)
    const asked = Number(Astro.url.searchParams.get('week') || NaN);
    if (!weeks.includes(asked)) {
        // a ?week= with no week list at all: retrieveWeeks turns a failed read into [], so this page would be the
        // season board in the week's place, cached for 3 days. Never cached; a season with no weeks yet loses little
        if (weeks.length === 0 && Astro.url.searchParams.get('week')) uncacheable(Astro);
        return { weeks };
    }
    const read = await retrieveWeek(season, asked, [category as WeeklyCategory], league).catch((e) => {
        console.error(`ERROR while loading the ${season} week ${asked} ${category} board: ${e}`);
        return null;
    });
    if (read === null || read.sacksUnavailable === true) uncacheable(Astro);
    return { weeks, week: asked, read };
}

/**
 * ACC-2026-0118 ('leaderboard-class-filter'): a CFB season player board's class read, done here in the page's frontmatter
 * because a failed or empty read must mark the response uncacheable, and on a streamed render a component's frontmatter
 * runs after the response's headers are built (Astro's renderPage copies them once the page frontmatter settles). `ids`
 * is null when the read failed and empty when the season has no class listing; the board says which, never "no
 * qualifying players". Undefined when the flag is off or no class is asked for (the page then passes nothing).
 *
 * `early`: a season before the rosters say what class a player was in that season (ACC-2026-0620). Those rows hold his
 * last-known class, so a 2019 freshman would sit on the senior board. Nothing is read, and the answer never changes, so
 * the page is cached as usual.
 */
export interface ClassRead { playerClass: PlayerClass; ids: Set<string> | null; early?: true }
export async function prepareClassRead(Astro: AstroGlobal, league: League, season: number): Promise<ClassRead | undefined> {
    if (league !== 'cfb' || !isFeatureEnabled('leaderboard-class-filter', Astro.locals)) return undefined;
    const playerClass = parseClass(Astro.url.searchParams);
    if (!playerClass) return undefined;
    if (season < ROSTER_DETAIL_FIRST_SEASON) return { playerClass, ids: null, early: true };
    const ids = await retrieveClassIds(league, season, playerClass).catch((e) => {
        console.error(`ERROR while loading the ${season} ${playerClass} class: ${e}`);
        return null;
    });
    if (!ids || ids.size === 0) uncacheable(Astro);
    return { playerClass, ids };
}
