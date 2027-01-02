// Game on Paper Plus ('gop-plus'): the pure half. The consumer tier rides on Pro's
// entitlement row, signed cookie and magic-link sign-in (utils/pro.ts); a `plus` row opens
// /plus/** only, and every Pro tier includes it. Storage is resources/plus.ts.
//
//   /plus                                 the subscriber's page (sign-in state, what Plus opens)
//   /plus/export/<league>/<id>/plays.csv  a game page's play-by-play, as the page renders it
//   /plus/export/<league>/<id>/box.csv    its advanced box score, one stat per row
//   /plus/api/teams                       GET / PUT the saved teams ("My teams" on the scoreboard)
//   /plus/fourth-downs                    the searchable fourth-down decision history (CFB; the NFL with 'nfl-fourth-down')
//   /plus/export/<league>/*-seasons.csv   a season finder's rows: player-seasons.csv, team-seasons.csv (features/seasonFinder/csv.ts)
//   /search/team-seasons, /nfl twin       the Team Season Finder ('team-season-finder'; a public path Plus gates)
//   /games/find, /<league>/games/find     the game finder, every league ('game-finder'; a public path Plus gates)

import { BASKETBALL_LEAGUES, LEAGUES, leaguePath, type League } from './league';
import type { ProcessedGame, ProcessedPlay } from '../resources/python';
import type { NbaGame } from '../resources/nbaGame';
import type { StoredEntitlement } from './pro';
import { cleanAbbreviation, formatDistance, formatYardline } from './misc';
import { toCsv } from './csv';
import { CFB_FLAGGED_TEAM_CATEGORIES, METRIC_YEAR, NFL_FLAGGED_TEAM_CATEGORIES, teamCategoryFirstSeason } from './constants';
import { isPlusBuilderMetric, isPlusTeamMetric } from './chartBuilder';
import { isPlusPreset } from './chartPresets';
import { hasPlusView, isFeatureEnabled, isFlagLive, isPlusLaunched, isPlusWithheld } from './features';
import { isAllTimePath } from './players';
import { PLUS_NEXT_COOKIE, PLUS_NEXT_TTL_S } from './plusNext';
import { GAME_WATCH_FLAG } from './gameWatchFlag';
import { isStatSearchPath } from './statSearch';
import { BBALL_SEASON_SEARCH_FLAG, bballSeasonSearchLeague } from './bballSeasonSearch';
import { BBALL_ALL_TIME_FLAG, bballAllTimeBoardLeague } from './bballAllTime';
import { isNgsPlusView, ngsLive } from './ngs';
import { boardsFor } from './leaderboards';
import { COACH_BOARDS, COACH_VIEW_SEASONS } from './coaches';
import { STAR_LEAGUES, type StarLeague } from './starredPlayers';
import { alertsLive } from './followAlerts';
import { parseSpecial } from './specialTeams';
import { parseTeamLeaders } from './teamLeaders';
import { RANKINGS_FLAG, parseRankingsView } from './rankings';
import { USAGE_DEFAULT_SORT, USAGE_FIRST_SEASON, usageSort } from './usageBoard';
import { FORM_FLAG, formSearch } from './form';

/** What the middleware puts on `locals.plus` for a viewer with any live entitlement. */
export interface PlusViewer extends StoredEntitlement { email: string }

export function isPlusPath(path: string): boolean {
    return path === '/plus' || path.startsWith('/plus/');
}

/**
 * The day (YYYY-MM-DD) Plus went on sale: set it in the pull request that turns 'gop-plus' 'on'; test/sitemapPlus.test.ts
 * fails without it. The sitemap dates the finished seasons' Plus boards with it, so crawlers come back for the teaser.
 */
export const PLUS_ON_SALE_SINCE: string | null = null;

/** The college team boards Plus opens beyond /plus/** (/year/<y>/teams/<slug>); the middleware gates them only while 'gop-plus' is on. */
export const PLUS_TEAM_BOARDS = ['drive-efficiency', 'deserved-wins', 'position-defense', 'turnover-luck', 'situational'] as const;

const PLUS_TEAM_BOARD_NAMES: Record<typeof PLUS_TEAM_BOARDS[number], string> = {
    'drive-efficiency': 'Drive Efficiency', 'deserved-wins': 'Deserved Wins', 'position-defense': 'Position Defense',
    'turnover-luck': 'Turnover Luck', 'situational': 'Situational',
};

/** The NFL team boards Plus opens (/nfl/year/<y>/teams/<slug>), owner 2026-12-06; gated the same way. */
export const PLUS_NFL_TEAM_BOARDS = ['turnover-luck', 'situational', 'drive-efficiency', 'deserved-wins', 'position-defense'] as const;

export const PLUS_NFL_TEAM_BOARD_NAMES: Record<typeof PLUS_NFL_TEAM_BOARDS[number], string> = {
    'turnover-luck': 'Turnover Luck', 'situational': 'Situational', 'drive-efficiency': 'Drive Efficiency',
    'deserved-wins': 'Deserved Wins', 'position-defense': 'Position Defense',
};

/** A team-board URL Plus gates, as its league, slug and season; null for any other path. */
export function plusTeamBoard(path: string): { league: 'cfb' | 'nfl'; slug: string; year: number } | null {
    const m = /^(\/nfl)?\/year\/(\d{4})\/teams\/([a-z-]+)\/?$/.exec(path);
    if (!m) return null;
    const league = m[1] ? 'nfl' : 'cfb';
    const boards: readonly string[] = league === 'nfl' ? PLUS_NFL_TEAM_BOARDS : PLUS_TEAM_BOARDS;
    return boards.includes(m[3]) ? { league, slug: m[3], year: Number(m[2]) } : null;
}

export const isPlusTeamBoardPath = (path: string): boolean => plusTeamBoard(path) !== null;

/** The rows a teaser shows before the Plus card (the board's top rows, in the order the board sorts them). */
export const PLUS_TEASER_ROWS = 5;
/** The rows of the talent, roster, position room and draft boards that stay free (owner 2026-12-31). */
export const PLUS_TOP_ROWS = 10;
/** The rows of a past season's player or team board that stay free (owner 2026-12-31); this season's boards are whole. */
export const PLUS_PAST_ROWS = 25;
/** A teaser cuts a board only when it has more qualifying rows than it shows; a shorter board is shown whole, with no card or paywall markup. */
export function teaserCutsBoard(qualifyingRows: number, rows = PLUS_TEASER_ROWS): boolean {
    return qualifyingRows > rows;
}

/**
 * The columns of the season stats boards that stay free (owner 2026-12-31, "main columns"); every other column, and sorting by it, is
 * Plus. The first is the free board's own sort. A board that is not here has no column limit.
 */
export const PLAYER_MAIN_COLUMNS: Record<string, string[]> = {
    passing: ['EPAplay', 'dropbacks', 'sack_adj_yards'], rushing: ['EPAplay', 'plays', 'yards'], receiving: ['EPAplay', 'comp', 'yards'],
};
export const TEAM_MAIN_COLUMNS: Record<string, string[]> = {
    differential: ['net_adj_epa', 'EPAplay_margin', 'yardsplay_margin', 'success_margin'],
    offensive: ['adj_off_epa', 'EPAplay_off', 'yardsplay_off', 'success_off'], defensive: ['adj_def_epa', 'EPAplay_def', 'yardsplay_def', 'success_def'],
};
/** The season stats boards those lists are for, in both leagues; a bare /teams or /players is the first of each. */
const STATS_BOARD = /^(?:\/nfl)?\/year\/(\d{4})\/(?:teams(?:\/(?:differential|offensive|defensive))?|players(?:\/(?:passing|rushing|receiving))?)\/?$/;
/** The coach boards: a season's, and the careers without a year. */
const COACH_BOARD = /^(?:\/nfl)?(?:\/year\/\d{4})?\/coaches(?:\/[a-z-]+)?\/?$/;
/**
 * A coach board that is Plus whole (owner 2026-12-31): the careers, or a past season. With teasers it answers at its own address with its
 * heading and the Plus card (CoachLeaderboardPage.astro), so what search engines list stays; this season's board keeps its first rows.
 */
function isClosedCoachBoard(path: string, on: (flag: string) => boolean): boolean {
    const m = /^(\/nfl)?(?:\/year\/(\d{4}))?\/coaches\/([a-z-]+)\/?$/.exec(path);
    return !!m && (!m[1] || on('nfl')) && on('coaches') && Number(m[2]) !== METRIC_YEAR && Object.hasOwn(COACH_BOARDS, m[3]);
}
/** What narrows a stats board to some of its rows: with it a past season's free top 25 would be 25 of each. */
const STATS_FILTERS = ['conference', 'tier', 'class', 'week', 'qualified'];
/** Where a reader without Plus goes instead of a filtered past season's board: that season's own board. Null: the page is theirs as asked. */
export function plusFreeView(path: string, query: URLSearchParams): string | null {
    const m = STATS_BOARD.exec(path);
    return m && Number(m[1]) < METRIC_YEAR && STATS_FILTERS.some((f) => query.has(f)) ? path : null;
}

/**
 * The rankings views Plus opens ('rankings-analytics', S10, owner 2026-12-15): /rankings?view=movement, volatility or gop, and
 * the NFL's GoP Power Rankings (/nfl/rankings). The poll table, /rankings itself, stays free.
 */
function isPlusRankingsView(path: string, query: URLSearchParams, enabled: (flag: string) => boolean): boolean {
    const m = /^(\/nfl)?\/rankings\/?$/.exec(path);
    return !!m && enabled(RANKINGS_FLAG) && (m[1] ? enabled('nfl') : parseRankingsView(query) !== 'poll');
}

// Free season pages also read a subscriber's entitlement for companion
// columns. Use the same path test in middleware, admin simulation and Workers.
export function isTeamLeadersPath(path: string, live: (flag: string) => boolean): boolean {
    const match = /^(\/nfl)?\/leaders\/teams\/?$/.exec(path);
    return !!match && (!match[1] || live('nfl')) && live('team-leaders');
}

function paidTeamSelection(path: string, query: URLSearchParams, live: (flag: string) => boolean): boolean {
    if (!isTeamLeadersPath(path, live)) return false;
    const league = path.startsWith('/nfl/') ? 'nfl' : 'cfb';
    return isPlusTeamMetric(parseTeamLeaders(query, league).metric);
}

/**
 * The all-time views of the leaders boards (ACC-2026-0450, owner 2026-12-22, "All-time in Plus"; one season stays free): Team
 * Leaders over every season or by program, Special Teams over every season, and the coach boards' ?view=seasons (their
 * careers stay free). Team Leaders' one-season view is every column of every past season, so once Plus launched it is Plus too (owner
 * 2026-12-31, isPlusGatedPage). The page's own parser reads the query, so a season or view the page does not list, which it answers
 * with its all-time board, is gated too.
 */
function isAllTimeLeadersView(path: string, query: URLSearchParams, enabled: (flag: string) => boolean): boolean {
    const m = /^(\/nfl)?\/(leaders\/teams|leaders\/special-teams|coaches\/([a-z-]+))\/?$/.exec(path);
    if (!m || (m[1] && !enabled('nfl'))) return false;
    const league = m[1] ? 'nfl' : 'cfb';
    if (m[2] === 'leaders/teams') return enabled('team-leaders') && parseTeamLeaders(query, league).view.kind !== 'season';
    if (m[2] === 'leaders/special-teams') return enabled('special-teams-leaders') && parseSpecial(query, league).season === null;
    return enabled('coach-all-time') && query.get('view') === COACH_VIEW_SEASONS && Object.hasOwn(COACH_BOARDS, m[3]) && !COACH_BOARDS[m[3]].notAllTime;
}

/**
 * Whether a gated page answers a reader without Plus with its teaser ('plus-teasers') instead of the 302 to the Plus
 * card: the Plus team boards, the all-time boards (football's and basketball's), the all-time leaders views, the Usage boards, the Form page and the rankings views, the gated pages people search for. The rest
 * (Season Search, the game finder, chart-builder URLs, NGS weeks) keep the redirect: their content is the query, not a page to rank.
 */
export function plusTeaserPage(path: string, locals?: { preview?: boolean; flagOverrides?: Record<string, boolean> }, query = new URLSearchParams()): boolean {
    const on = (flag: string) => isFeatureEnabled(flag, locals);
    return on('plus-teasers') && !paidTeamSelection(path, query, on)
        && (isPlusTeamBoardPath(path) || isAllTimePath(path) || bballAllTimeBoardLeague(path) !== null || isUsageBoardPage(path, on) || isFormPlusPage(path, on) || isPlusRankingsView(path, query, on)
            || isAllTimeLeadersView(path, query, on) || isTeamLeadersPath(path, on) || isClosedCoachBoard(path, on));
}

/**
 * The season Usage board (/year/<y>/players/usage and the NFL twin, utils/usageBoard.ts), a Plus page under the 12-11 rule
 * (owner 2026-12-12): live only with 'usage-leaderboard' on, from its first season, and the NFL site for the twin. Otherwise
 * its route is the 404 (routes/leaderboards.ts preparePlayerCategory), never a sale.
 */
function isUsageBoardPage(path: string, enabled: (flag: string) => boolean): boolean {
    const m = /^(\/nfl)?\/year\/(\d{4})\/players\/usage\/?$/.exec(path);
    return !!m && (!m[1] || enabled('nfl')) && enabled('usage-leaderboard') && Number(m[2]) >= USAGE_FIRST_SEASON;
}

const FORM_PAGE = /^(\/nfl)?(?:\/year\/(\d{4}))?\/form\/?$/;

/**
 * The Form page (/year/<y>/form, the /form index and the NFL twins, utils/form.ts), a Plus page with a teaser (owner
 * 2026-12-23): live only with 'form' on, in one of the league's seasons, and the NFL site for the twin. Otherwise its
 * route is the 404 (routes/form.ts prepareForm), never a sale.
 */
function isFormPlusPage(path: string, enabled: (flag: string) => boolean): boolean {
    const m = FORM_PAGE.exec(path);
    return !!m && enabled(FORM_FLAG) && (!m[1] || enabled('nfl')) && (!m[2] || LEAGUES[m[1] ? 'nfl' : 'cfb'].seasons.includes(Number(m[2])));
}

/**
 * The teasers of the Usage boards (owner 2026-12-12, "Default view only") and the Form page are the default view only:
 * this season, the default sort or controls. For a reader without Plus asking one for another season or view, the default
 * view's path (the middleware redirects there); null for the default view itself or any other page. A season past this one
 * goes there too, and so does the /form index.
 */
export function plusTeaserDefault(path: string, query: URLSearchParams): string | null {
    const form = FORM_PAGE.exec(path);
    if (form) return Number(form[2]) === METRIC_YEAR && formSearch(query) === '' ? null : `${form[1] ?? ''}/year/${METRIC_YEAR}/form`;
    const m = /^(\/nfl)?\/year\/(\d{4})\/players\/usage\/?$/.exec(path);
    if (!m) return null;
    // an unknown ?sort= renders the default sort already (usageSort)
    if (Number(m[2]) === METRIC_YEAR && usageSort(query.get('sort')) === USAGE_DEFAULT_SORT) return null;
    return `${m[1] ?? ''}/year/${METRIC_YEAR}/players/usage`;
}

/**
 * Whether a board's own route renders it: its flag on for the viewer and the season at or past its first. Otherwise
 * the route 404s (routes/leaderboards.ts), and Plus must not sell it: the gate leaves that 404 to everyone.
 */
export function teamBoardLive(slug: string, year: number, enabled: (flag: string) => boolean, league: 'cfb' | 'nfl' = 'cfb'): boolean {
    const flag = (league === 'nfl' ? NFL_FLAGGED_TEAM_CATEGORIES : CFB_FLAGGED_TEAM_CATEGORIES).find(([c]) => c === slug)?.[1];
    const first = teamCategoryFirstSeason(slug, league);
    // an NFL board also needs the NFL site itself: with 'nfl' off its route is a 404, so Plus must not sell it
    return (league !== 'nfl' || enabled('nfl')) && !!flag && enabled(flag) && (first === undefined || year >= first);
}

/**
 * Whether a chart builder URL (/charts/builder, /nfl/charts/builder) draws a Plus chart: Players mode, where the viewer's
 * flags render it (routes/charts.ts reads ?entity= only then), a Plus ready-made chart's two stats together (chartPresets.ts), or a
 * Plus stat on either team axis.
 */
function isPlusBuilderChart(path: string, query: URLSearchParams, enabled: (flag: string) => boolean): boolean {
    if (!/^(\/nfl)?\/charts\/builder\/?$/.test(path)) return false;
    if (query.get('entity') === 'player' && enabled('chart-builder-v2') && enabled('chart-builder-players')) return true;
    if (enabled('chart-builder-v2') && enabled('chart-presets') && isPlusPreset(query.get('x'), query.get('y'))) return true;
    return [query.get('x'), query.get('y')].some((m) => !!m && isPlusBuilderMetric(m, enabled('team-leaders')));
}

/** A basketball league's page (/nba, /wnba, /mbb, /wbb and below): where the depth layer's sections render (features.ts BBALL_PLUS_FLAGS). */
export function isBasketballPath(path: string): boolean {
    return /^\/(nba|wnba|mbb|wbb)(\/|$)/.test(path);
}

/**
 * The college player page's Plus sections: Value, Running Value, Similar Seasons past the first few, what a Player Score is made of,
 * and what the schedule-adjusted number is made of.
 */
export const CFB_PLAYER_PLUS_FLAGS = ['cfb-player-war', 'cfb-running-value', 'cfb-similar-seasons', 'cfb-player-scores', 'cfb-player-schedule-adjustment'];
/**
 * Free pages whose depth is Plus, by path. To add one: a line here (the middleware and the shared cache read it), its part's name in
 * plusGatedPageNames, and in the page's prepare step `playerSectionLocked(Astro.locals)` taking the Plus part out of the props.
 */
export const CFB_BOARD_PLUS_FLAGS: Record<string, string> = {
    // talent, rosters, position rooms, recruiting and the draft: this season's first rows and the main columns are free (owner 2026-12-31)
    '/rooms': 'cfb-position-rooms', '/talent': 'cfb-talent-results', '/stay-or-go': 'cfb-stay-or-go',
    '/stadiums': 'cfb-stadiums', '/territory': 'cfb-territory', // the maps are free, the tables past the first rows are not
    '/movers': 'cfb-movers', // the players
    // the transfer portal: what each school lost and gained is Plus past the first teams
    '/transfers': 'cfb-transfer-classes', // and a team's transfers by name
    '/portal': 'cfb-portal-totals', // and by position, by day and by team; the season's totals are free
    '/continuity': 'cfb-roster-continuity', // and one team's history
    '/rosters': 'cfb-roster-board',
    // the program boards and the coaches: the first rows free
    '/head-coaches': 'cfb-coach-wins', '/hometowns': 'cfb-hometowns',
    '/draft': 'cfb-draft-pipeline', '/high-schools': 'cfb-high-schools', '/recruiting': 'cfb-freshman-classes', '/styles': 'cfb-team-styles',
    '/travel': 'cfb-travel', '/all-time-roster': 'cfb-all-time-roster',
    '/teams/compare': 'team-compare', '/nfl/teams/compare': 'team-compare', // past two teams
    '/schedule-strength': 'cfb-schedule-strength', // by side of the ball and what is left; the overall ranks are free
    '/play': 'cfb-daily-games', // the past days; today's games are free
    '/nfl/coordinators': 'nfl-coordinators', // what they had to work with
    '/battles': 'cfb-unit-battles', // games still to come; finished games are free
    '/roles': 'cfb-role-changes', // past the first five of each list
    '/field-matchup': 'cfb-field-matchup', // the starters and the edges; the group ranks are free
    // the What-If tools: one fixed answer free, the building and the full tables Plus
    '/playoff/formats': 'cfb-playoff-formats', '/schedule-swap': 'cfb-schedule-swap', '/rankings/build': 'cfb-rank-builder',
    '/realignment': 'cfb-realignment', '/conferences/paths': 'cfb-title-paths', '/milestones': 'cfb-milestones',
};
/**
 * The football projections and lines, Plus from the first row: no teaser and no free part (owner 2026-12-31, "not the projections and
 * lines, at all"), each with the flags that make it a page. A reader without Plus gets the Plus card once Plus launched (isPlusGatedPage);
 * until then each page is as its own flag leaves it.
 */
export const PLUS_ONLY_PAGES: Record<string, string[]> = {
    '/predictions': ['prediction-tracker'], '/nfl/predictions': ['prediction-tracker', 'nfl'],
    '/lines': ['cfb-line-board'], '/against-the-spread': ['cfb-betting-record'], '/win-totals': ['cfb-win-totals'], '/yards': ['cfb-yards-projections'],
};
/**
 * The views of the partly free football boards that are Plus from the first row (owner 2026-12-31): a past season, and what each of
 * `params` picks (a team, a state, a coach's view). The board's own address, this season, keeps its free rows (CFB_BOARD_PLUS_FLAGS).
 */
export const PLUS_BOARD_VIEWS: Record<string, { flag: string; params: string[] }> = {
    '/head-coaches': { flag: 'cfb-coach-wins', params: [] },
    '/nfl/coordinators': { flag: 'nfl-coordinators', params: ['coach', 'view'] },
    '/high-schools': { flag: 'cfb-high-schools', params: ['state', 'school', 'q'] },
    '/hometowns': { flag: 'cfb-hometowns', params: ['state', 'team'] },
    '/recruiting': { flag: 'cfb-freshman-classes', params: ['state', 'team', 'group'] },
    '/talent': { flag: 'cfb-talent-results', params: ['view'] },
    '/rosters': { flag: 'cfb-roster-board', params: [] },
    '/continuity': { flag: 'cfb-roster-continuity', params: ['team'] },
    '/rooms': { flag: 'cfb-position-rooms', params: ['room', 'view'] },
    '/draft': { flag: 'cfb-draft-pipeline', params: ['draft', 'school', 'state', 'group', 'round'] },
    '/stadiums': { flag: 'cfb-stadiums', params: ['conference'] },
    '/territory': { flag: 'cfb-territory', params: ['week'] },
};
/** The head coach pages that are Plus whole: records, two to four side by side, the last three seasons, the hot seat, and a coach's career. */
const COACH_PAGE = /^\/head-coaches\/([^/]+)\/?$/;
const COACH_PAGE_FLAGS: Record<string, string> = { compare: 'cfb-coach-compare', recent: 'cfb-coach-recent', 'hot-seat': 'cfb-coach-hot-seat' };
/** A view of PLUS_BOARD_VIEWS, or one of the coach pages, with its page live. */
function isPlusBoardView(path: string, query: URLSearchParams, on: (flag: string) => boolean): boolean {
    const coach = COACH_PAGE.exec(path)?.[1];
    if (coach) return on(Object.hasOwn(COACH_PAGE_FLAGS, coach) ? COACH_PAGE_FLAGS[coach] : 'cfb-coach-records');
    const key = path.replace(/\/$/, ''), board = PLUS_BOARD_VIEWS[key];
    if (!board || !on(board.flag) || (key.startsWith('/nfl/') && !on('nfl'))) return false;
    const season = query.get('season');
    // the default view spelled out is the board itself
    const picks = (p: string) => { const v = query.get(p); return !!v && !(p === 'view' && ['team', 'rooms', 'season'].includes(v)); };
    return (!!season && season !== String(METRIC_YEAR)) || board.params.some(picks);
}
/** Football pages addressed by an id or a name, with the flags of their Plus parts; the first pattern a path matches is its own. */
export const FOOTBALL_PLUS_PAGES: [path: RegExp, flags: string[]][] = [
    [/^\/players\/positions\/[a-z]+\/?$/, ['cfb-player-lists']], // the first rows are free, the rest and the page's filters are Plus
    [/^\/players\/\d+\/?$/, ['player-pass-direction', 'player-profile-tiles', 'cfb-player-careers', ...CFB_PLAYER_PLUS_FLAGS]],
    [/^\/nfl\/players\/\d+\/?$/, ['player-pass-direction', 'player-profile-tiles', 'nfl-player-war']],
    [/^\/team\/\d+\/review\/?$/, ['cfb-season-review']], // Deserved Wins
    [/^\/team\/\d+\/wins\/?$/, ['cfb-win-path']], // Deserved Wins
    [/^(\/nfl)?\/team\/\d+\/history\/?$/, ['team-history']], // the situations and the rest; the record by season is free
    [/^\/team\/\d+\/?$/, ['team-epa-timeline', 'cfb-team-pulse']], // of the pulse, the portal's losses and gains
    [/^\/nfl\/team\/\d+\/?$/, ['team-epa-timeline']],
    [/^(\/nfl)?\/charts\/team-epa\/?$/, ['team-epa-timeline']],
    [/^\/year\/\d{4}\/team\/\d+\/?$/, ['similar-team-seasons']], // past the first few
    [/^\/nfl\/year\/\d{4}\/team\/\d+\/?$/, ['similar-team-seasons', 'nfl-team-tendencies']],
    [/^\/conference\/[^/]+\/?$/, ['cfb-conference-compare']],
    [STATS_BOARD, ['gop-plus']], // the extra columns, and a past season past its first rows
    [COACH_BOARD, ['coaches']], // past the first coaches and the board's own column; careers and past seasons whole
];

/**
 * A football player page (/players/<id>, /nfl/players/<id>) with a Plus section live: the Passing Direction panel in both
 * leagues ('player-pass-direction', owner 2026-12-12 ~17:55 ET, "Plus with teaser") and the Value block
 * ('cfb-player-war', owner 2026-12-22 21:48 ET, "Make it a Plus feature"; 'nfl-player-war', owner 2026-12-31). Once Plus launched, a reader
 * without Plus gets the section's header and the Plus card, a Plus reader its numbers (playerSectionLocked). The middleware
 * reads the entitlement here while a flag is live for the viewer; cacheKey.ts rendersForPlus keeps a Plus reader off the
 * shared copy once one is 'on'. The boards of CFB_BOARD_PLUS_FLAGS and the other pages of FOOTBALL_PLUS_PAGES are read the same way (ACC-2026-0688).
 */
export function isPlusPlayerPath(path: string, live: (flag: string) => boolean): boolean {
    const board = CFB_BOARD_PLUS_FLAGS[path.replace(/\/$/, '')];
    if (board) return live(board);
    return FOOTBALL_PLUS_PAGES.find(([page]) => page.test(path))?.[1].some(live) ?? false;
}

/** Whether a Plus section of the free football player page (Passing Direction, the Value block) shows this viewer its header and the Plus card instead of its numbers. */
export function playerSectionLocked(locals: { flagOverrides?: Record<string, boolean>; plus?: unknown; adminPlus?: boolean } | undefined): boolean {
    return isPlusLaunched(locals) && !hasPlusView(locals);
}

/**
 * The basketball depth pages of their own (features.ts BBALL_PLUS_FLAGS): the league shot map, the WAR/VORP,
 * points-over-expected and lineup leaderboards, and the impact board beyond BPM (owner 2026-12-11, NM-0374: "BPM free,
 * rest Plus"): the multi-year board, the NBA's Season vs Current view (the WNBA's too, with 'wnba-current-impact') and the college impact board, which is RAPM alone. Live only with the
 * league's flag and the page's own flag on (isFlagLive: the flag before its Plus gate); otherwise the route serves what it
 * serves today.
 */
export function isBasketballPlusPage(path: string, query: URLSearchParams, live: (flag: string) => boolean): boolean {
    // the playoff scorers' three-year windows; the one-postseason board stays free
    if (/^\/nba\/series\/scorers\/?$/.test(path)) return query.get('view') === 'windows' && live('nba') && live('bball-playoff-scorers');
    if (/^\/nba\/players\/multi-year\/?$/.test(path)) return live('nba') && live('bball-multi-year-impact');
    // the draft page's season-by-season view; the classes and the reader's own board stay free
    const draft = /^\/(mbb|wbb)\/draft\/?$/.exec(path);
    if (draft) return query.get('view') === 'seasons' && live(draft[1]) && live('bball-draft-board');
    const m = /^\/(nba|wnba|mbb|wbb)\/(shots|leaderboards)\/?$/.exec(path);
    if (!m || !live(m[1])) return false;
    if (m[2] === 'shots') return live('bball-league-shots');
    // the boards live inside 'bball-leaderboards-v2': off, the route 404s, so nothing to gate
    const board = query.get('board');
    if (!live('bball-leaderboards-v2')) return false;
    if (((board === 'value' || board === 'poe') && live('bball-war-boards')) || board === 'lineups') return true;
    // a bare college URL is the teams board without Plus (utils/leaderboards.ts defaultBoard), so only ?board=impact is gated
    if (m[1] === 'mbb' || m[1] === 'wbb') return board === 'impact';
    // Season vs Current is the impact board's: the board the route resolves (utils/leaderboards.ts parseControls), which is
    // impact for a missing, empty or unknown ?board= too
    const resolved = boardsFor(live('bball-war-boards')).find((b) => b === board) ?? 'impact';
    const vsCurrent = m[1] === 'nba' || (m[1] === 'wnba' && live('wnba-current-impact')); // the WNBA's view, NM-0407
    return vsCurrent && resolved === 'impact' && query.get('impact') === 'current';
}

/**
 * The game finder of any league (/games/find for college football, /<league>/games/find), with 'game-finder' on and, for a
 * prefixed league, its site flag ('nfl', 'nba', ...): otherwise the route is the site's 404, never a sale.
 */
function isGameFinderPage(path: string, enabled: (flag: string) => boolean): boolean {
    const m = /^(?:\/(nfl|nba|wnba|mbb|wbb))?\/games\/find\/?$/.exec(path);
    return !!m && (!m[1] || enabled(m[1])) && enabled('game-finder');
}

/** The Team Season Finder (/search/team-seasons and the /nfl twin), with 'team-season-finder' on and, for the twin, 'nfl'. */
function isTeamSeasonFinderPage(path: string, enabled: (flag: string) => boolean): boolean {
    const m = /^(?:\/(nfl))?\/search\/team-seasons\/?$/.exec(path);
    return !!m && (!m[1] || enabled(m[1])) && enabled('team-season-finder');
}

/** Several live games on one page (/watch and the /nfl twin, utils/gameWatch.ts), with its flag on and, for the twin, 'nfl'. */
function isGameWatchPage(path: string, enabled: (flag: string) => boolean): boolean {
    const m = /^(?:\/(nfl))?\/watch\/?$/.exec(path);
    return !!m && (!m[1] || enabled(m[1])) && enabled(GAME_WATCH_FLAG);
}

/**
 * The public pages a Plus entitlement opens once 'gop-plus' is on: five college and five NFL team boards, the game finder of
 * every league (isGameFinderPage), the Team Season Finder (isTeamSeasonFinderPage), the game watch page (isGameWatchPage), the stat search (football's and basketball's), the all-time boards (football's and
 * basketball's), the Usage boards (isUsageBoardPage), the Form page (isFormPlusPage), a chart builder URL plotting a Plus stat or players
 * (isPlusBuilderChart), a week's NFL Next Gen Stats board (utils/ngs.ts isNgsPlusView; the season board stays free), the
 * rankings views (isPlusRankingsView; the poll table stays free), the football projections and lines (PLUS_ONLY_PAGES), the all-time leaders views (isAllTimeLeadersView), and the basketball depth pages (isBasketballPlusPage).
 * Only a page its own flag (and, for a board, its first season) renders: any other is its route's 404
 * for everyone, never a sale of a page that does not exist. The middleware gates on it, and utils/cacheKey.ts skipsCache keeps
 * these pages out of Workers Caching while they are gated for everyone.
 */
export function isPlusGatedPage(path: string, locals?: { preview?: boolean; flagOverrides?: Record<string, boolean> }, query = new URLSearchParams()): boolean {
    const on = (flag: string) => isFeatureEnabled(flag, locals);
    const board = plusTeamBoard(path);
    if (board) return teamBoardLive(board.slug, board.year, on, board.league);
    // a basketball all-time board renders only inside its league's namespace: with the league off it is the 404, never a sale
    // (and a category the board list lacks is the page's 404, never a sale either)
    const allTimeLeague = bballAllTimeBoardLeague(path);
    if (allTimeLeague) return on(allTimeLeague) && on(BBALL_ALL_TIME_FLAG);
    const whole = PLUS_ONLY_PAGES[path.replace(/\/$/, '')];
    if (whole) return isPlusLaunched(locals) && whole.every(on);
    if (isPlusLaunched(locals) && (isPlusBoardView(path, query, on) || isClosedCoachBoard(path, on))) return true;
    return (isStatSearchPath(path) && on('stat-search')) || (bballSeasonSearchLeague(path) !== null && on(BBALL_SEASON_SEARCH_FLAG))
        || (isAllTimePath(path) && on('all-time-leaderboards')) || isUsageBoardPage(path, on) || isFormPlusPage(path, on)
        || isPlusBuilderChart(path, query, on) || isNgsPlusView(path, query, on) || isGameFinderPage(path, on) || isTeamSeasonFinderPage(path, on) || isGameWatchPage(path, on)
        || isPlusRankingsView(path, query, on) || isAllTimeLeadersView(path, query, on) || paidTeamSelection(path, query, on)
        || (isPlusLaunched(locals) && isTeamLeadersPath(path, on))
        || (isPlusLaunched(locals) && isBasketballPlusPage(path, query, (flag) => isFlagLive(flag, locals)));
}

/** A path as a link carries it, split into the path and its query. */
function splitHref(href: string): [string, URLSearchParams] {
    href = href.split('#', 1)[0];
    const q = href.indexOf('?');
    return q < 0 ? [href, new URLSearchParams()] : [href.slice(0, q), new URLSearchParams(href.slice(q + 1))];
}

/**
 * Whether `href` is a basketball Plus page (isBasketballPlusPage) this viewer cannot have yet, because Plus has not launched
 * (features.ts isPlusWithheld): the middleware answers the site's 404, and menus, tabs and selects leave the link out.
 */
export function isPlusPageWithheld(href: string, locals?: Parameters<typeof isPlusWithheld>[0]): boolean {
    return isPlusWithheld(locals) && isBasketballPlusPage(...splitHref(href), (flag) => isFlagLive(flag, locals));
}

/** The marker a link to a Plus page carries (the chart builder's metric and Players options use the same words). */
export const PLUS_MARK = ' (Plus)';

/**
 * PLUS_MARK for a link to `path` when Plus has launched for this viewer (isPlusLaunched: 'gop-plus' 'on', or an admin's
 * ?flags=gop-plus:on) and the page is Plus-gated (isPlusGatedPage). Otherwise '' (the link reads as it always has). It waits
 * for the launch, not a preview cookie, like the Header's other public-only entries: a preview-only marker would change
 * every preview viewer's Header and every byte-identity snapshot cut from one. Every viewer gets it once launched,
 * subscribers too, as in the chart builder: it says where the page belongs, not whether this viewer may open it.
 */
export function plusMark(path: string, locals?: { preview?: boolean; flagOverrides?: Record<string, boolean> }): string {
    // a link's query decides some pages (the basketball boards' ?board=value / poe / lineups): it reaches isPlusGatedPage
    const [p, query] = splitHref(path);
    return isPlusLaunched(locals) && isPlusGatedPage(p, locals, query) ? PLUS_MARK : '';
}

/** BBALL_PLUS_FLAGS grouped as the pricing card names them, plus the flags of the basketball Plus pages (isBasketballPlusPage). */
export const BBALL_PLUS_PARTS: Record<string, string[]> = {
    // 'bball-leaderboards-v2' alone renders the Lineups board, a Plus page (isBasketballPlusPage) with no flag of its own
    lineups: ['bball-lineups', 'bball-lineup-finder', 'bball-wall-group', 'bball-ingame-lineups', 'bball-lineup-shotchart', 'bball-leaderboards-v2'],
    'on/off': ['bball-on-off', 'bball-player-on-off'],
    'WAR and impact beyond BPM': ['bball-impact', 'bball-current-impact', 'wnba-current-impact', 'bball-war', 'bball-war-boards', 'bball-epv', 'bball-poe', 'bball-impact-scatter', 'bball-college-impact-scatter', 'bball-impact-box', 'bball-career', 'bball-multi-year-impact'],
    'play types': ['bball-play-types', 'bball-play-styles', 'wnba-play-styles', 'bball-situational'],
    'the shot finder': ['bball-shot-filters', 'bball-league-shots'],
    'build-your-own player tables': ['bball-player-table'],
    'projected box scores': ['bball-projected-box'],
    'projected minutes for the whole league': ['bball-league-minutes'],
    'splits without garbage time': ['bball-garbage-free'],
    'tournament odds': ['bball-bracketology-odds'],
    'career charts': ['bball-career-chart'],
    'team win profiles': ['bball-win-profile'],
    'three-year playoff numbers': ['bball-playoff-scorers'],
    'draft picks’ college seasons': ['bball-draft-board'],
};

/** A part that renders only on one page, so the card names it only with that page live: the tournament odds are on the college
 *  bracketology view, the three-year playoff numbers on the NBA's playoff scorers, the projected box scores and minutes on an NBA page, the draft picks' seasons on the college draft pages, the career
 *  charts under the player comparison, the win profiles in the team page's season block. */
const BBALL_PART_PAGE: Record<string, (enabled: (flag: string) => boolean) => boolean> = {
    'tournament odds': (enabled) => enabled('bball-bracketology') && (enabled('mbb') || enabled('wbb')),
    'three-year playoff numbers': (enabled) => enabled('nba'),
    'projected box scores': (enabled) => enabled('nba'),
    'projected minutes for the whole league': (enabled) => enabled('nba'),
    'career charts': (enabled) => enabled('bball-compare'),
    'team win profiles': (enabled) => enabled('bball-team-season'),
    'draft picks’ college seasons': (enabled) => enabled('mbb') || enabled('wbb'),
};

/** The basketball depth layer's parts (BBALL_PLUS_PARTS) live for the viewer; none without a basketball league live. */
export function bballPlusParts(enabled: (flag: string) => boolean): string[] {
    if (!['nba', 'wnba', 'mbb', 'wbb'].some(enabled)) return [];
    return Object.entries(BBALL_PLUS_PARTS).filter(([name, flags]) => flags.some(enabled) && (BBALL_PART_PAGE[name]?.(enabled) ?? true)).map(([name]) => name);
}

/** A part flag that renders only inside another: the WAR and Shot Making boards live in 'bball-leaderboards-v2' (config.ts).
 *  The changelog's list (bballPlusItems) honors it; the Plus card names a part from any one of its flags (plusCard.test). */
const BBALL_PART_REQUIRES: Record<string, string> = { 'bball-war-boards': 'bball-leaderboards-v2', 'wnba-play-styles': 'bball-play-styles' };
const partLive = (enabled: (flag: string) => boolean) => (f: string) => enabled(f) && (!BBALL_PART_REQUIRES[f] || enabled(BBALL_PART_REQUIRES[f]));

const BBALL_WAR_PART = 'WAR and impact beyond BPM';
const BBALL_WAR_FLAGS = ['bball-war', 'bball-war-boards', 'bball-career'];
/** bballPlusParts with the card's WAR group as two items, each named only when its own flags are live (the changelog's list). */
export function bballPlusItems(enabled: (flag: string) => boolean): string[] {
    return bballPlusParts(enabled).flatMap((p) => (p !== BBALL_WAR_PART ? (BBALL_PLUS_PARTS[p].some(partLive(enabled)) ? [p] : []) : [
        ...(BBALL_WAR_FLAGS.some(partLive(enabled)) ? ['WAR'] : []),
        ...(BBALL_PLUS_PARTS[p].filter((f) => !BBALL_WAR_FLAGS.includes(f)).some(partLive(enabled)) ? ['impact beyond BPM'] : []),
    ]));
}

/**
 * The football parts Plus holds, grouped so that the card has one line per group, as basketball has its one: the line's opening,
 * then each part's flag, its name on the line, and any other flag its page needs. A part's page and lock are in
 * CFB_BOARD_PLUS_FLAGS or FOOTBALL_PLUS_PAGES; test/plusCard.test.ts holds the two together.
 */
export const FOOTBALL_PLUS_PARTS: Record<string, [flag: string, name: string, needs?: string][]> = {
    'before college football games, ': [
        ['cfb-unit-battles', 'the run and pass battles'], ['cfb-field-matchup', 'the starters across from each other'],
        ['cfb-daily-games', 'the past days of the daily games'],
    ],
    'for every college football team, ': [
        ['cfb-talent-results', 'results against recruiting talent'], ['cfb-schedule-strength', 'schedule strength by side of the ball'],
        ['cfb-role-changes', 'the full list of players whose role grew or shrank'], ['cfb-team-styles', 'the full table of team styles'], ['cfb-travel', 'travel miles'],
        ['cfb-conference-compare', 'conferences compared by depth and head to head'], ['cfb-all-time-roster', 'the historic roster builder'],
    ],
    'on football team pages, ': [
        ['team-epa-timeline', 'the EPA timeline'], ['team-history', 'the record in every situation'], ['team-compare', 'three or four teams side by side'],
        ['nfl-team-tendencies', 'NFL play tendencies', 'nfl'],
    ],
    'the college football What-If tools: ': [
        ['cfb-playoff-formats', 'playoff formats'], ['cfb-schedule-swap', 'schedule swaps'], ['cfb-rank-builder', 'build your own rankings'],
        ['cfb-realignment', 'realignment'], ['cfb-title-paths', 'conference title paths'], ['cfb-milestones', 'the full milestone watch'],
        ['cfb-stay-or-go', 'staying in college against the NFL draft'], ['cfb-stadiums', 'every stadium in a table'], ['cfb-territory', 'the territory map week by week'],
    ],
    'the college football transfer portal: ': [
        ['cfb-portal-totals', 'losses and gains by position, day and team'], ['cfb-transfer-classes', 'every transfer class'],
        ['cfb-transfer-players', "each team's transfers by name", 'cfb-transfer-classes'], ['cfb-roster-continuity', "every team's continuity"],
        ['cfb-roster-board', 'transfers and returning production on the roster board'], ['cfb-team-pulse', 'the portal count on team pages'],
    ],
    'college football coaches: ': [
        ['cfb-coach-wins', 'wins above expected for every head coach'], ['cfb-coach-records', "every coach's career and record"],
        ['cfb-coach-recent', "every coach's last three seasons"], ['cfb-coach-compare', 'up to four coaches compared'], ['cfb-coach-hot-seat', 'the hot seat'],
    ],
    'college football recruiting and the draft: ': [
        ['cfb-draft-pipeline', "every program's draft picks"], ['cfb-high-schools', 'every high school'], ['cfb-freshman-classes', 'every freshman class'],
        ['cfb-hometowns', 'where every team recruits'],
    ],
    'on football player pages, ': [
        ['player-pass-direction', 'passing by direction'], ['cfb-player-careers', 'the career arc'], ['player-profile-tiles', 'the percentile profile'], ['cfb-player-schedule-adjustment', 'the defenses behind a schedule-adjusted number'],
    ],
};
/** How the Plus card names each page of PLUS_ONLY_PAGES (test/plusCard.test.ts holds the two together). */
export const PLUS_ONLY_NAMES: [path: string, name: string][] = [
    ['/lines', 'our spread, total and win chance beside the market'], ['/win-totals', 'win totals'], ['/yards', 'projected yards for teams and players'],
    ['/against-the-spread', 'records against the spread'], ['/predictions', 'how our college picks have done'], ['/nfl/predictions', 'how our NFL picks have done'],
];
/** The card's line for each group of FOOTBALL_PLUS_PARTS with a part live for the viewer. */
export function footballPlusLines(enabled: (flag: string) => boolean): string[] {
    return Object.entries(FOOTBALL_PLUS_PARTS).flatMap(([opening, parts]) => {
        const live = parts.filter(([flag, , needs]) => enabled(flag) && (!needs || enabled(needs))).map(([, name]) => name);
        return live.length ? [`${opening}${listPhrase(live)}`] : [];
    });
}

/**
 * The public pages Plus adds, as the pricing card names them: only those whose own flags are on for the viewer. With them,
 * the season Expected and Luck turnover rows the team pages drop while a Turnover Luck board is gated (utils/fiveFactors.ts).
 */
export function plusGatedPageNames(enabled: (flag: string) => boolean): string[] {
    const boards = PLUS_TEAM_BOARDS.filter((c) => teamBoardLive(c, Number.MAX_SAFE_INTEGER, enabled)).map((c) => PLUS_TEAM_BOARD_NAMES[c]);
    const nflBoards = PLUS_NFL_TEAM_BOARDS.filter((c) => teamBoardLive(c, Number.MAX_SAFE_INTEGER, enabled, 'nfl')).map((c) => PLUS_NFL_TEAM_BOARD_NAMES[c]);
    const luck = (['cfb', 'nfl'] as const).filter((l) => teamBoardLive('turnover-luck', Number.MAX_SAFE_INTEGER, enabled, l)).map((l) => l === 'cfb' ? 'college' : 'NFL');
    const bballLive = bballPlusParts(enabled);
    const lines = PLUS_ONLY_NAMES.filter(([path]) => PLUS_ONLY_PAGES[path].every(enabled)).map(([, name]) => name);
    return [
        ...(lines.length ? [`football projections and lines: ${listPhrase(lines)}`] : []),
        ...(boards.length ? [`the ${listPhrase(boards)} college team ${boards.length > 1 ? 'boards' : 'board'}`] : []),
        ...(nflBoards.length ? [`the ${listPhrase(nflBoards)} NFL team ${nflBoards.length > 1 ? 'boards' : 'board'}`] : []),
        // the free team pages drop these for every viewer: Plus sells them on the Turnover Luck boards, not on those pages
        ...(luck.length ? [`each season's expected turnovers and turnover luck, which leave the free ${listPhrase(luck)} team pages for the Turnover Luck boards`] : []),
        ...(ngsLive(enabled) ? ['the weekly NFL Next Gen Stats boards'] : []),
        ...(bballLive.length ? [`basketball ${listPhrase(bballLive)}`] : []),
        // every league's: college football has no site flag, so the finder's own flag is enough to name it
        ...(enabled('game-finder') ? ['the game finder'] : []),
        ...(enabled('stat-search') ? [enabled('season-finder-v2') ? 'the Season Finder' : 'Season Search'] : []),
        ...(enabled('team-season-finder') ? ['the Team Season Finder'] : []),
        ...(enabled(GAME_WATCH_FLAG) ? ['the live games page'] : []),
        'every column of the football team and player stats boards, and past seasons in full',
        ...(enabled('coaches') ? ['every football head coach on the coach boards, with careers and past seasons'] : []),
        ...(enabled('all-time-leaderboards') ? ['the all-time player boards'] : []),
        ...(enabled('team-leaders') ? ['Team Leaders for one season, all time and by program'] : []),
        ...(enabled('special-teams-leaders') ? ['the all-time special teams boards'] : []),
        ...(enabled('coach-all-time') ? ['the all-time coach season boards'] : []),
        // basketball's (ACC-2026-0360): with 'bball-all-time' and a league whose pages are live, as isPlusGatedPage holds them
        ...(enabled(BBALL_ALL_TIME_FLAG) && BASKETBALL_LEAGUES.some((l) => enabled(l)) ? ['the basketball career boards'] : []),
        ...(enabled('usage-leaderboard') ? ['the player Usage boards'] : []),
        ...(enabled(FORM_FLAG) ? ['the Form page'] : []),
        ...(enabled('cfb-running-value') ? ['running value by game on college football player pages'] : []),
        ...(enabled('cfb-player-scores') ? ['what each college football player score is made of'] : []),
        ...(enabled('cfb-player-lists') ? ['the full lists of college football players by position'] : []),
        ...(enabled('cfb-position-rooms') ? ['the numbers and players behind each college football position room'] : []),
        ...(enabled('cfb-movers') ? ['the college football players changing most on Movers'] : []),
        ...footballPlusLines(enabled),
        ...(enabled('nfl-coordinators') && enabled('nfl') ? ['the talent each NFL coordinator had and how the unit did against it'] : []),
        ...(enabled('cfb-season-review') || enabled('cfb-win-path') ? ['how many games each college football team deserved to win, on its season pages'] : []),
        ...(enabled('similar-team-seasons') ? ['the longer list of similar seasons on football team pages'] : []),
        ...(enabled('cfb-similar-seasons') ? ['the full list of similar seasons on college football player pages'] : []),
        ...(enabled('cfb-player-war') ? ['wins above replacement on college football player pages'] : []),
        ...(enabled('nfl-player-war') && enabled('nfl') ? ['wins above replacement on NFL player pages'] : []),
        ...(enabled(RANKINGS_FLAG) ? ['the college poll Movement, Volatility and GoP vs Polls views'] : []),
        ...(enabled(RANKINGS_FLAG) && enabled('nfl') ? ['the NFL GoP Power Rankings'] : []),
        new Intl.ListFormat('en').format(['the chart builder\'s advanced efficiency stats', ...(enabled('chart-builder-v2') && enabled('chart-presets') ? ['two of its ready-made charts'] : []), ...(enabled('chart-builder-v2') && enabled('chart-builder-players') ? ['player charts'] : [])]),
    ];
}

/** How the Plus card and /plus name each league of a Plus piece, in the order they list them. */
export const PLUS_LEAGUE_NAMES: Record<PlusPieceLeague, string> = {
    cfb: 'college football', nfl: 'NFL', nba: 'NBA', wnba: 'WNBA', mbb: "men's college basketball", wbb: "women's college basketball",
};
type PlusPieceLeague = 'cfb' | 'nfl' | 'nba' | 'wnba' | 'mbb' | 'wbb';
/** The basketball flag that carries each per-league Plus piece to the basketball pages (ACC-2026-0360). */
export const BBALL_EXPORT_FLAG = 'bball-csv-export';
export const BBALL_MY_TEAMS_FLAG = 'bball-my-teams';

/**
 * Whether a per-league Plus piece reaches a league's pages for this viewer: college football always, the NFL with its site,
 * a basketball league with its site and the piece's own basketball flag. Otherwise its pages are the 404 (or lack the
 * piece), so neither the card nor /plus names it, and the export answers 404.
 */
export function plusPieceLive(league: PlusPieceLeague, bballFlag: string, enabled: (flag: string) => boolean): boolean {
    if (league === 'cfb') return true;
    return enabled(league) && (league === 'nfl' || enabled(bballFlag));
}

/** "college football, NFL and NBA": the leagues of a Plus piece (PLUS_EXPORT_LEAGUES, SAVED_TEAM_LEAGUES) live for the viewer. */
export function plusLeagues(leagues: readonly PlusPieceLeague[], bballFlag: string, enabled: (flag: string) => boolean): string {
    return listPhrase(leagues.filter((l) => plusPieceLive(l, bballFlag, enabled)).map((l) => PLUS_LEAGUE_NAMES[l]));
}

/** The leagues whose starred players a Plus account keeps ('starred-players-sync'). */
export function starSyncLeagues(enabled: (flag: string) => boolean): StarLeague[] {
    return enabled('starred-players-sync') && enabled('bball-starred-players') ? STAR_LEAGUES.filter((l) => enabled(l)) : [];
}

/**
 * Everything the Plus card on /pricing says Plus includes, each part only while its own flags are on for the viewer: the
 * /plus pieces (CSV export and My teams sync: PLUS_EXPORT_LEAGUES, SAVED_TEAM_LEAGUES, basketball with its own flags;
 * the fourth-down history), then the public pages Plus gates (plusGatedPageNames).
 */
export function plusCardItems(enabled: (flag: string) => boolean): string[] {
    // /plus/fourth-downs: college always, its FBS season board with 'cfb-plus-fourth-downs', the NFL view with its board
    const fourth = [
        // the FBS season board is Plus's only while the free college Fourth Downs board ('cfb-fourth-downs', the same read) is off
        `college football${enabled('cfb-plus-fourth-downs') && !enabled('cfb-fourth-downs') ? ' (with a season board of every FBS team)' : ''}`,
        ...(enabled('nfl') && enabled('nfl-fourth-down') ? ['the NFL (with a season board of every team)'] : []),
    ];
    // The pages lead and the CSV export comes last, for personal use: it carries the feeds' play-by-play, which no
    // paid line leads with or resells until counsel has read the sources' terms (ACC-2026-0177, ACC-2026-0173/0185)
    return [
        `the searchable fourth-down decision history for ${listPhrase(fourth)}`,
        ...plusGatedPageNames(enabled),
        `My teams on the ${plusLeagues(SAVED_TEAM_LEAGUES, BBALL_MY_TEAMS_FLAG, enabled)} scoreboards synced to your account`,
        ...(starSyncLeagues(enabled).length ? [`starred ${listPhrase(starSyncLeagues(enabled).map((l) => PLUS_LEAGUE_NAMES[l]))} players synced to your account`] : []),
        ...(alertsLive(enabled) ? ['alerts for the teams and players you follow: injury status, big moves in our ratings and season highs'] : []),
        `CSV export of the play-by-play and box score from ${plusLeagues(PLUS_EXPORT_LEAGUES, BBALL_EXPORT_FLAG, enabled)} game pages, for personal use`,
    ];
}

/** "a", "a and b", "a, b and c". */
export function listPhrase(items: readonly string[]): string {
    return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Pro's sign-in pages, which Plus shares: 'gop-plus' opens these even while 'pro' is off. */
export function isSharedSignInPath(path: string): boolean {
    return ['/pro/login', '/pro/auth', '/pro/logout', '/pro/google', '/pro/google/callback'].includes(path.replace(/\/$/, ''));
}

/** Machine endpoints: no entitlement is a bare status, never a redirect to a page. */
export function isPlusApiPath(path: string): boolean {
    return path.startsWith('/plus/api/');
}

// ---- Return-to after sign-in ----

/**
 * The page a reader without Plus was sent away from: the middleware sets it on the gate's redirect to the Plus card,
 * and the sign-in that follows (proSignInResponse, magic link or Google) lands there instead of /plus, then clears it.
 * A cookie, not a ?next= on /pricing, so the pricing URL (and its cache key) never varies and no link can name a target.
 * Host-only, SameSite=Lax. A magic link opened in another browser (a mail app's own, on a phone) has no cookie, so the link
 * carries the page too (resources/pro.ts createLoginToken). Not HttpOnly: a cached free page sets it from the browser
 * (utils/plusReturn.ts), and a browser drops a script's write over an HttpOnly cookie, so the reader would land on an
 * older page. It holds a path on this site and nothing else, and is checked before every use (plusReturnPath).
 */
export { PLUS_NEXT_COOKIE };
const NEXT_MAX = 1024;
const NEXT_BASE = 'https://return.invalid';

/** Where a sign-in may return to: never back into sign-in, billing, the APIs or a download. /account itself is fine (a GET
 * that changes nothing); the pages under it (an emailed address change or deletion) are not. */
function returnable(path: string): boolean {
    const p = path.replace(/^\/preview(?=\/|$)/, '') || '/';
    return /^\/account\/?$/.test(p) || !/^\/(pro|billing|account|admin|api|plus\/api|plus\/export)(\/|$)/.test(p);
}

/** The game page a CSV export link sits on (plusExportHref), or null for any other path. */
function exportGamePage(path: string): string | null {
    const m = /^(\/preview)?\/plus\/export\/([a-z]+)\/(\d{1,12})\/[^/]+\/?$/.exec(path);
    return m && isExportLeague(m[2]) ? `${m[1] ?? ''}${leaguePath(m[2], `/game/${m[3]}`)}` : null;
}

/**
 * The cookie's value for a gated page's path and query, or null when it is not a page to come back to. A CSV export is
 * remembered as its game page, where the reader clicked it. Encoded, so the value has no ';' ',' or space.
 */
export function plusNextValue(pathAndQuery: string): string | null {
    const path = plusReturnPath(encodeURIComponent(exportGamePage(pathAndQuery.split('?')[0]) ?? pathAndQuery));
    return path ? encodeURIComponent(path) : null;
}

/** The Set-Cookie for PLUS_NEXT_COOKIE: a plusNextValue, or '' with 0 seconds to clear it. */
export function plusNextCookie(value: string, requestUrl: string | URL, maxAgeS = PLUS_NEXT_TTL_S): string {
    const secure = new URL(requestUrl).protocol === 'https:' ? ' Secure;' : '';
    return `${PLUS_NEXT_COOKIE}=${value}; Path=/; Max-Age=${maxAgeS};${secure} SameSite=Lax`;
}

/**
 * The same-origin path a cookie value names, or null. Only a plain absolute path survives: one leading '/', no
 * backslash, no control character, no scheme or host after resolving, at most NEXT_MAX characters, and a returnable page.
 */
export function plusReturnPath(raw: string | null | undefined): string | null {
    if (!raw || raw.length > NEXT_MAX * 3) return null;
    let v: string;
    try { v = decodeURIComponent(raw); } catch { return null; }
    if (v.length > NEXT_MAX || !v.startsWith('/') || v.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(v)) return null;
    let u: URL;
    try { u = new URL(v, NEXT_BASE); } catch { return null; }
    if (u.origin !== NEXT_BASE) return null;
    const out = `${u.pathname}${u.search}`;
    // checked after resolving too: '/x/..//host' resolves to '//host', which a browser reads as another site
    return !out.startsWith('//') && returnable(u.pathname) ? out : null;
}

/** The leagues whose game pages export: football's game page, and basketball's with 'bball-csv-export' (plusPieceLive). */
export const PLUS_EXPORT_LEAGUES = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const satisfies readonly League[];
const PLUS_EXPORT_FILES = ['plays.csv', 'box.csv'] as const;
export type PlusExportFile = typeof PLUS_EXPORT_FILES[number];

export function isExportLeague(v: unknown): v is typeof PLUS_EXPORT_LEAGUES[number] {
    return typeof v === 'string' && (PLUS_EXPORT_LEAGUES as readonly string[]).includes(v);
}

export function isExportFile(v: unknown): v is PlusExportFile {
    return typeof v === 'string' && (PLUS_EXPORT_FILES as readonly string[]).includes(v);
}

/** A game id as the game page takes it: ESPN's numeric id. */
export const isGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);
/** A basketball game id as the basketball reads take it (resources/nbaGames.ts assertGameId). */
export const isBballGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{6,12}$/.test(v);

/** The export's link from a game page. */
export function plusExportHref(league: League, gameId: string | number, file: PlusExportFile): string {
    return `/plus/export/${league}/${gameId}/${file}`;
}

/**
 * The price text of Plus's two plans from env (`PLUS_PRICE_MONTHLY`, `PLUS_PRICE_ANNUAL`, e.g. "$6/mo"), for a card shown
 * while Checkout isn't configured. Null reads "Price to come". Nothing sells from it: a sale goes through
 * /billing/checkout, which records what the buyer agreed to.
 */
export function plusPrices(get: (name: string) => string | undefined): { monthly: string | null; annual: string | null } {
    const price = (term: 'MONTHLY' | 'ANNUAL') => (get(`PLUS_PRICE_${term}`) ?? '').trim().slice(0, 40) || null;
    return { monthly: price('MONTHLY'), annual: price('ANNUAL') };
}

// ---- saved teams ----

/** The scoreboards with "My teams": football's, and basketball's with 'bball-my-teams' (plusPieceLive). */
export const SAVED_TEAM_LEAGUES = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const;
export type SavedTeamLeague = typeof SAVED_TEAM_LEAGUES[number];
export type SavedTeams = Record<SavedTeamLeague, string[]>;
/** Per league; a scoreboard filter, not a roster. */
export const SAVED_TEAMS_MAX = 40;

/** Any input to a clean `{cfb, nfl, ...}` of distinct ESPN team ids per SAVED_TEAM_LEAGUES league, capped; anything else is dropped. */
export function parseSavedTeams(raw: unknown): SavedTeams {
    const src = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const out = {} as SavedTeams;
    for (const lg of SAVED_TEAM_LEAGUES) {
        const ids = (Array.isArray(src[lg]) ? src[lg] as unknown[] : [])
            .map((v) => String(v ?? '').trim())
            .filter((v) => /^\d{1,8}$/.test(v));
        out[lg] = [...new Set(ids)].slice(0, SAVED_TEAMS_MAX);
    }
    return out;
}

/** The stored lists plus the leagues ever saved: an empty list in `set` is a cleared list, not a missing one. */
export interface SavedState { teams: SavedTeams; set: SavedTeamLeague[] }

/** Where a sign-in lands: /plus for a Plus-only row, and for anyone while 'pro' is off (its pages are the 404). */
export function signInLanding(tier: string | undefined, proOn: boolean, plusOn: boolean): '/pro' | '/plus' {
    if (!plusOn) return '/pro';
    return tier === 'plus' || !proOn ? '/plus' : '/pro';
}

// ---- CSV exports ----

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v: unknown, places: number): number | null => {
    const n = num(v);
    return n === null ? null : Math.round(n * 10 ** places) / 10 ** places;
};

/** The clock the plays table shows: Q1 12:34, OT, 2OT. */
function playClock(play: Pick<ProcessedPlay, 'period' | 'clock'>): string {
    if (play.period > 5) return `${play.period - 4}OT`;
    if (play.period === 5) return 'OT';
    return `Q${play.period} ${play.clock?.displayValue ?? ''}`.trim();
}

export const PLAYS_CSV_COLUMNS = [
    'game_id', 'play_number', 'period', 'clock', 'offense_id', 'offense', 'defense_id', 'defense',
    'down', 'distance', 'yards_to_endzone', 'situation', 'play_type', 'description', 'away_score', 'home_score',
    'scoring_play', 'ep_before', 'ep_after', 'epa', 'offense_wp_before', 'offense_wp_after', 'wpa',
    'fourth_down_recommendation', 'go_wp', 'fg_wp', 'punt_wp',
] as const;

/**
 * The game page's play-by-play as CSV: one row per play the plays table lists, in its order, with the
 * columns it shows (time, offense, the down-and-distance and description, EPA, WP, WPA) and the expanded
 * row's EP before/after and fourth-down bot inputs. `gameId` is the route's (the processed payload names it `gameId`). Win probabilities are 0-1 for the offense, as the
 * table's WP% column is.
 */
export function playsCsv(game: Pick<ProcessedGame, 'plays'>, gameId: string): string {
    const rows = (game.plays ?? []).map((p: any) => {
        const home = { id: p.homeTeamId, location: p.homeTeamName, abbreviation: p.homeTeamAbbrev };
        const away = { id: p.awayTeamId, location: p.awayTeamName, abbreviation: p.awayTeamAbbrev };
        const offHome = String(p.start?.pos_team?.id) === String(home.id);
        const off = offHome ? home : away;
        const def = offHome ? away : home;
        const offAbbr = cleanAbbreviation(off);
        const defAbbr = cleanAbbreviation(def);
        const typeText = p.type?.text ?? '';
        const situation = p.penalty_assessed_on_kickoff === true
            ? 'Assessed on Kickoff'
            : `${formatDistance(p.period, p.start?.down, typeText, p.start?.distance, p.start?.yardsToEndzone)} at ${formatYardline(p.start?.yardsToEndzone, offAbbr, defAbbr, typeText)}`;
        return [
            gameId, p.game_play_number, p.period, playClock(p), off.id, offAbbr, def.id, defAbbr,
            p.start?.down, p.start?.distance, p.start?.yardsToEndzone, situation, typeText, p.text, p.awayScore, p.homeScore,
            p.scoringPlay === true, round(p.expectedPoints?.before, 3), round(p.expectedPoints?.after, 3), round(p.expectedPoints?.added, 3),
            round(p.winProbability?.before, 4), round(p.winProbability?.after, 4), round(p.winProbability?.added, 4),
            p.start?.down == 4 ? (p.fourth_down_recommendation ?? null) : null,
            p.start?.down == 4 ? round(p.go_wp, 4) : null, p.start?.down == 4 ? round(p.fg_wp, 4) : null, p.start?.down == 4 ? round(p.punt_wp, 4) : null,
        ];
    });
    return toCsv([[...PLAYS_CSV_COLUMNS], ...rows]);
}

export const BOX_CSV_COLUMNS = ['game_id', 'section', 'team_id', 'team', 'player', 'stat', 'value'] as const;
/** The fields that say who a box row is about; every other scalar field is a stat. */
const BOX_TEAM_KEYS = ['pos_team', 'def_pos_team', 'team_id'];
const BOX_PLAYER_KEYS = ['athlete_name', 'passer_player_name', 'rusher_player_name', 'receiver_player_name', 'player_name', 'player'];

/**
 * The advanced box score (`advBoxScore`, the full-game box the page's Team Stats and player tables
 * render) as tidy CSV: one row per section, team, player and stat. Sections keep the processor's names
 * (team, pass, rush, receiver, defensive, turnover, situational, drives, ...), so a section added upstream
 * exports without a change here. Text stats are exported too; nested objects are not.
 */
export function boxCsv(game: Pick<ProcessedGame, 'advBoxScore' | 'header'>, gameId: string): string {
    const teams = new Map<string, string>();
    for (const c of game.header?.competitions?.[0]?.competitors ?? []) {
        if (c?.team?.id != null) teams.set(String(c.team.id), cleanAbbreviation(c.team));
    }
    const rows: unknown[][] = [];
    const box = (game.advBoxScore ?? {}) as unknown as Record<string, unknown>;
    for (const section of Object.keys(box).sort()) {
        const recs = box[section];
        if (!Array.isArray(recs)) continue;
        for (const rec of recs) {
            if (!rec || typeof rec !== 'object') continue;
            const r = rec as Record<string, unknown>;
            const teamKey = BOX_TEAM_KEYS.find((k) => r[k] != null);
            const teamId = teamKey ? String(r[teamKey]) : null;
            const playerKey = BOX_PLAYER_KEYS.find((k) => typeof r[k] === 'string' && r[k] !== '');
            const player = playerKey ? r[playerKey] : null;
            for (const [stat, value] of Object.entries(r)) {
                if (BOX_TEAM_KEYS.includes(stat) || BOX_PLAYER_KEYS.includes(stat)) continue;
                if (value !== null && typeof value === 'object') continue;
                const v = typeof value === 'number' ? round(value, 4) : value;
                rows.push([gameId, section, teamId, teamId ? teams.get(teamId) ?? null : null, player, stat, v]);
            }
        }
    }
    return toCsv([[...BOX_CSV_COLUMNS], ...rows]);
}

export const BBALL_PLAYS_CSV_COLUMNS = [
    'game_id', 'play_number', 'play_id', 'period', 'clock', 'team_id', 'team', 'play_type', 'description', 'away_score', 'home_score',
    'scoring_play', 'score_value', 'shooting_play', 'athlete_id', 'athlete_id_2', 'home_win_prob', 'wp_delta', 'x', 'y',
] as const;

const sideAbbr = (game: Pick<NbaGame, 'home' | 'away'>) => {
    const m = new Map<string, string>();
    for (const s of [game.home, game.away]) if (s?.team?.id != null) m.set(String(s.team.id), cleanAbbreviation(s.team));
    return m;
};

/**
 * A basketball game page's play-by-play (ACC-2026-0360) as CSV: one row per play in the game's order, with what its plays
 * table and win-probability chart read (period, clock, team, description, score, the home win probability and its change)
 * and the shot's court location (the feed's legacy x/y, null for a play with none). The page's `NbaGame`, whichever source
 * the page read it from (resources/nbaGame.ts fromDataApi / fromProcessor), so the file matches the page.
 */
export function bballPlaysCsv(game: Pick<NbaGame, 'plays' | 'home' | 'away'>, gameId: string): string {
    const teams = sideAbbr(game);
    const rows = (game.plays ?? []).map((p) => [
        gameId, p.n, p.id, p.period, p.clock, p.teamId, p.teamId == null ? null : teams.get(String(p.teamId)) ?? null,
        p.typeText, p.text, p.awayScore, p.homeScore, p.scoringPlay, p.scoreValue, p.shootingPlay, p.athleteId, p.athleteId2,
        round(p.homeWinProb, 4), round(p.wpDelta, 4), p.xLegacy, p.yLegacy,
    ]);
    return toCsv([[...BBALL_PLAYS_CSV_COLUMNS], ...rows]);
}

/** Player fields that name the player or draw the page (the `player` column carries the name). */
const BBALL_PLAYER_SKIP = new Set(['name', 'short_name', 'headshot', 'split']);

/**
 * A basketball game page's box score as tidy CSV, football's BOX_CSV_COLUMNS: one row per section, team, player and stat.
 * Sections: `team` (the team box), `rates` (four factors and ratings) and `player` (each player's box line): the
 * ones both sources carry, so a game's file keeps its shape when the nightly ingest replaces the processor's payload (the
 * processor-only splits and expected rows are left out).
 * A null stat is exported as an empty cell, as the page shows a dash; nothing is invented.
 */
export function bballBoxCsv(game: Pick<NbaGame, 'home' | 'away'>, gameId: string): string {
    const rows: unknown[][] = [];
    for (const side of [game.away, game.home]) {
        if (!side?.team) continue;
        const teamId = String(side.team.id);
        const abbr = cleanAbbreviation(side.team);
        const push = (section: string, player: string | null, rec: object | null | undefined, skip?: Set<string>) => {
            for (const [stat, value] of Object.entries(rec ?? {})) {
                if (skip?.has(stat) || (value !== null && typeof value === 'object')) continue;
                rows.push([gameId, section, teamId, abbr, player, stat, typeof value === 'number' ? round(value, 4) : value]);
            }
        };
        push('team', null, side.box, new Set(['team_id']));
        push('rates', null, side.rates);
        for (const p of side.players ?? []) push('player', p.name, p, BBALL_PLAYER_SKIP);
    }
    return toCsv([[...BOX_CSV_COLUMNS], ...rows]);
}

/** `gop-<league>-<id>-plays.csv`: what the browser saves the file as. */
export function exportFilename(league: League, gameId: string, file: PlusExportFile): string {
    return `gop-${league}-${gameId}-${file}`;
}
