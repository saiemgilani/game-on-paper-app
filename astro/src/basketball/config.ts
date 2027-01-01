// The per-league basketball config: everything the basketball pages need that differs between the NBA, the WNBA and
// men's and women's college basketball. One entry per BASKETBALL_LEAGUES slug (the Record type refuses a missing one).
// Leaf data (team lists, court geometry, dark-logo lists) stays in src/nba/**; this file only points at it.
import { LEAGUES, leagueSource, NBA_GAMES_SOURCE, WNBA_LOGO_ABBR, isBasketball, type BasketballLeague, type League, type SdvSource } from '../utils/league';
import { COURT, NCAA_COURTS, NCAA_W_COURTS, WNBA_COURT, WNBA_COURT_1997, WNBA_COURT_2004, WNBA_RESTRICTED_AREA } from '../nba/data/court';
import { MBB_MEMBERS_2027 } from '../nba/data/mbbMembers';
import { MBB_MEMBER_SEASONS, MBB_MEMBER_SEASONS_THROUGH } from '../nba/data/mbbMemberSeasons';
import { MBB_CONFERENCES, MBB_TEAMS, mbbFranchiseOf, mbbSeasonsOf, mbbTeamByEspnId, mbbTeamInSeason } from '../nba/data/mbbTeams';
import { WBB_MEMBERS_2027 } from '../nba/data/wbbMembers';
import { WBB_MEMBER_SEASONS, WBB_MEMBER_SEASONS_THROUGH } from '../nba/data/wbbMemberSeasons';
import { WBB_CONFERENCES, WBB_TEAMS, wbbFranchiseOf, wbbSeasonsOf, wbbTeamByEspnId, wbbTeamInSeason } from '../nba/data/wbbTeams';
import { placeholderAt, type PlaceholderLocation } from '../nba/data/placeholder';
import { NETS_TEAM_ID, TEAMS, franchiseOf, teamByEspnId, teamById, teamInSeason, type Team } from '../nba/data/teams';
import { WNBA_TEAMS, wnbaFranchiseOf, wnbaLogoId, wnbaSeasonsOf, wnbaTeamByEspnId, wnbaTeamInSeason } from '../nba/data/wnbaTeams';
import { NBA_LEADER_BARS, type LeaderBars, type LeaderWindow } from '../nba/data/leaders';
import { RANK_MIN, type RankMins } from '../nba/data/ranks';
import { mbbGamesInScope, mbbLeaderBars, mbbSeasonGames, netsTricode, wbbGamesInScope, wbbLeaderBars, wbbSeasonGames, wnbaLeaderBars, wnbaSeasonGames } from '../nba/seasonRange';
import { seasonLabel } from '../nba/seasons';
import { NBA_DARK_LOGO_ABBRS } from '../nba/scoreboard';

export type PeriodKind = 'quarter' | 'half';
/** A rule from season `from` (END year: 2016 is 2015-16; a WNBA season is its year) until the next era. */
export interface RegulationEra { from: number; periods: 2 | 4; kind: PeriodKind; periodMinutes: number }
export interface Regulation { periods: number; kind: PeriodKind; periodMinutes: number }
export type Court = { readonly [K in keyof typeof COURT]: number };
export interface CourtEra { from: number; court: Court }
type SeasonLabelStyle = 'span' | 'year';
export type Pronoun = 'his' | 'her';
/** A league's words for one of its players, in the copy written about that player. Text every league shares says "the player". */
export interface PronounWords { he: string; him: string; his: Pronoun; His: string }
const PRONOUN_WORDS: Readonly<Record<Pronoun, PronounWords>> = {
    his: { he: 'he', him: 'him', his: 'his', His: 'His' },
    her: { he: 'she', him: 'her', his: 'her', His: 'Her' },
};
export const pronounWords = (pronoun: Pronoun): PronounWords => PRONOUN_WORDS[pronoun];
export type DarkLogoStrategy =
    | { kind: 'abbr'; logoLeague: string; abbrs: ReadonlySet<string> }
    | { kind: 'id'; logoLeague: string; league?: 'mbb' | 'wbb' }
    // D22: the board's ESPN team id -> today's logo abbreviation, so an old board's WAS / TUL / NYL still gets a dark logo
    // `logoId` re-keys an id by season first (wnbaLogoId: the 2000-02 Portland Fire under the 2026 Fire's 132052)
    | { kind: 'idKeyed'; logoLeague: string; abbrById: Readonly<Record<string, string>>; logoId?: (espnId: string, season?: number | null) => string }
    | { kind: 'none' };
interface FeaturedTeam { statsTeamId: number; espnTeamId: number; menuLabel: string; tricode(season: number): string }
type LandingKind = 'featured-team' | 'teams-index';
type ShotDashboardsSource = 'stats-api' | 'ncaa' | 'none';
export interface MenuItem { label: string; path: string }
/** One scoreboard group: ESPN's cdn `group=<id>` and the selector's label. */
export interface ScoreboardGroup { id: string; label: string }
/** A league with more games a day than one board shows (college): ESPN's no-group board is `default`, `all` its every-team group. */
export interface ScoreboardGroups { default: 'top25'; all: string; conferences: readonly ScoreboardGroup[] }
interface TeamModule {
    all: readonly Team[];
    byEspnId(espnId: number): Team | undefined;
    /** the team as it was that season; undefined = unknown id */
    inSeason(teamId: number, season: number): Team | undefined;
    /** a current franchise's team id for any tricode it has used */
    franchiseOf(tricode: string): number | undefined;
    /** the seasons of the franchise holding `teamId` in `season` (the season pickers' options); undefined = unknown id */
    seasonsOf(teamId: number, season: number): readonly number[] | undefined;
}

export interface BasketballConfig {
    league: BasketballLeague;
    /** the ESPN-keyed schema the game page reads (schedule, pbp, team_box, player_box, play_wp, game_*_rates) */
    gamesSource: SdvSource;
    /** stats.nba.com / stats.wnba.com LeagueID; null for college */
    statsLeagueId: '00' | '10' | null;
    /** regular-season game ids in the shots table start with this ('002'); null = no filter */
    regularGameIdPrefix: string | null;
    /** the shot data's provider as page copy ('stats.nba.com'); null when the league has no shot dashboards */
    statsSourceLabel: string | null;
    /** ascending `from`; used only when a game carries no regulation of its own */
    regulation: readonly RegulationEra[];
    overtimeMinutes: number;
    seasonLabelStyle: SeasonLabelStyle;
    /** the earliest ?date= the scoreboard accepts (ISO day) */
    firstScoreboardDay: string;
    /** the zone whose calendar day a game belongs to on the scoreboard */
    scoreboardTimeZone: string;
    /** seconds; the live scoreboard and a live game page refresh at this rate all year */
    scoreboardRefresh: number;
    darkLogo: DarkLogoStrategy;
    /** D21/D37: the WP panel's model sentence, only what sdv-py records; trusted config, rendered unescaped */
    wpModelNote: string;
    featuredTeam: FeaturedTeam | null;
    /** ascending `from` */
    courts: readonly CourtEra[];
    teams: TeamModule;
    landing: LandingKind;
    /** the Header's top-row links, paths relative to the league prefix: the first heads the row, then the grouped menus
     *  (BASKETBALL_NAV's Leaderboards and Season), then the rest */
    headerMenu: readonly MenuItem[];
    shotDashboards: ShotDashboardsSource;
    /** regular-season games per team in a season: the scale of the season-total thresholds (rankMins) */
    regularSeasonGames(season: number): number;
    /** the players' pronoun in chart copy ("her season FG%") */
    pronoun: Pronoun;
    /** D31: the rolling leaders' per-game bars in a season (the NBA's 5 FGA / 3 3PA, scaled by game volume) */
    leaderBars(season: number): LeaderBars;
    /** D29: the provider's placeholder shot location, left out of the location charts and counted; unset = every shot is located */
    placeholderLocation?: PlaceholderLocation;
    /** absent: one board a day (NBA, WNBA). Present: ?group=top25|all|<conference id> (spec D3, Task 6) */
    scoreboardGroups?: ScoreboardGroups;
    /** ESPN's college feeds put field goals they did not locate at the rim, (25, 0); the game shot chart drops the impossible ones (Task 4) */
    espnRimPlaceholder?: boolean;
    /**
     * Owner ruling D44 (R6): the season's games in scope (regular season + postseason) for leagues whose dashboards include the
     * postseason (college, D23). Absent: thresholds keep regularSeasonGames (NBA, WNBA). Plan #9 makes rankMins read it.
     */
    gamesInScope?: (season: number) => number;
    /**
     * Owner rulings D33/D39 (R12): the first season (END year) ESPN publishes betting lines for the league, measured (Task 5 Step 0).
     * From it on, an ingested final without a line says the line is not in the warehouse; absent: "No line" everywhere (NBA, WNBA).
     */
    linesFromSeason?: number;
    /** Owner ruling D36 (R11): 'status' renders a day's cards in Live / Upcoming / Final sections with jump links (college). Absent: one grid. */
    scoreboardGrouping?: 'status';
    /** The first season (END year) ESPN's player box scores list minutes, when the league lists earlier ones without (measured on the released files). Women's college has none from 2004 to 2013, but its pages start in 2019. */
    boxMinutesFrom?: number;
    /** The shot dashboards' first season when it is later than the league's first listed season (stats.ncaa.org charts from 2019). */
    shotFirstSeason?: number;
    /** D25: the source has no PIE (college box scores), so its column, header item and sort key are hidden. */
    hidePie?: true;
    /**
     * D26: the leaders page reads only the last `days` days of player games (a season-wide read is over the API's 50,000-row cap)
     * and offers these windows. `days` counts inclusive dates (R-P4): the read is [latest - (days - 1), latest], so 49 is the
     * latest game date and the 48 before it; never subtract `days` itself.
     */
    leadersRead?: { days: number; windows: readonly LeaderWindow[] };
    /** D43/D47: the current season's members (a committed table), for the sitemap and current-season team links, which make no API read. */
    currentMembers?: { season: number; ids: readonly number[] };
    /** R-P11: each team's member seasons through `through` (a generated table), for the season pickers; seasons after it are unknown. */
    memberSeasons?: { through: number; seasons: ReadonlyMap<number, readonly number[]> };
}

/** Every basketball league's top row: Scoreboard · Leaderboards ▾ · Season ▾ · Teams · Players · Tools ▾ (the menus from BASKETBALL_NAV). */
const TOP_ROW: readonly MenuItem[] = [{ label: 'Scoreboard', path: '/scoreboard' }, { label: 'Teams', path: '/teams' }, { label: 'Players', path: '/players' }];

/**
 * One grouped-menu entry (path relative to the league prefix). It shows only in `leagues` (every basketball league when
 * absent), only while every flag in `flags` is enabled (the flag that gates its page), and, with `cup`, only in the NBA
 * Cup window (utils/nbaCup.ts isCupWindow).
 */
interface NavItem extends MenuItem { leagues?: readonly BasketballLeague[]; flags?: readonly string[]; cup?: true }
export interface NavSection { heading?: string; items: readonly NavItem[] }
export interface NavMenu { label: string; sections: readonly NavSection[] }

const PRO: readonly BasketballLeague[] = ['nba', 'wnba'];
const COLLEGE: readonly BasketballLeague[] = ['mbb', 'wbb'];
const LB = 'bball-leaderboards-v2';
const teamBoard = (label: string, group: string): NavItem => ({ label, path: `/leaderboards?board=teams&group=${group}`, flags: [LB] });

/**
 * The basketball Header's dropdowns, one shared list for the four leagues (the 2026-12-11 regroup, football's shape):
 * Leaderboards and Season sit on the top row, Tools' entries go above the site-wide Glossary, Data & Sources and Changelog.
 * Each entry deep-links the page (and board) it names; the leaderboards' board labels (utils/leaderboards.ts BOARD_LABEL)
 * match these.
 */
export const BASKETBALL_NAV: { leaderboards: NavMenu; season: NavMenu; tools: NavMenu } = {
    leaderboards: {
        label: 'Leaderboards',
        sections: [
            { heading: 'Players', items: [
                { label: 'Impact (RAPM, SPM, BPM)', path: '/leaderboards?board=impact', leagues: PRO, flags: [LB] },
                // college impact is RAPM alone (utils/leaderboards.ts IMPACT_COLLEGE)
                { label: 'Impact (RAPM)', path: '/leaderboards?board=impact', leagues: COLLEGE, flags: [LB] },
                { label: 'Wins Above Replacement', path: '/leaderboards?board=value', flags: [LB, 'bball-war-boards'] },
                { label: 'Shot Making', path: '/leaderboards?board=poe', flags: [LB, 'bball-war-boards'] },
                { label: 'Skill Scores', path: '/players/skills', leagues: ['nba'], flags: ['bball-skills'] },
                { label: 'Player Ranks', path: '/players/ranks', leagues: PRO, flags: ['bball-player-rank-table'] },
                { label: 'Ratings by Date', path: '/players/ratings', leagues: PRO, flags: ['bball-past-ratings'] },
                { label: 'Shot Defense', path: '/players/shot-defense', leagues: ['nba'], flags: ['bball-shot-defense'] },
                { label: 'Best Stretches', path: '/players/stretches', leagues: ['nba'], flags: ['bball-best-stretches'] },
                { label: 'Multi-Year Impact', path: '/players/multi-year', leagues: ['nba'], flags: ['bball-multi-year-impact'] },
                { label: 'Recent Form', path: '/leaders' },
                // the career boards (utils/bballAllTime.ts): "Career", not football's "All-Time", since the box scores start in 2001-02 at the earliest
                { label: 'Career Leaders', path: '/all-time/players/pts', flags: ['bball-all-time'] },
            ] },
            { heading: 'Teams', items: [
                teamBoard('Team Ratings', 'ratings'), teamBoard('Four Factors', 'factors'), teamBoard('Team Strength', 'strength'), teamBoard('Game Flow', 'flow'),
                { label: 'Lineups', path: '/leaderboards?board=lineups', flags: [LB] },
            ] },
            { heading: 'Coaches', items: [
                { label: 'Coaches', path: '/coaches', leagues: PRO, flags: ['bball-coaches'] },
                { label: 'Coaches', path: '/coaches', leagues: COLLEGE, flags: ['bball-college-coaches'] },
                { label: 'Timeout Habits', path: '/teams/timeouts?view=coaches', leagues: ['nba'], flags: ['bball-timeout-habits'] },
            ] },
        ],
    },
    season: {
        label: 'Season',
        sections: [{ items: [
            { label: 'The Daily', path: '/daily', leagues: PRO, flags: ['bball-daily'] },
            { label: 'Mini Games', path: '/play', leagues: PRO, flags: ['bball-mini-games'] },
            { label: 'Standings', path: '/standings', leagues: PRO, flags: ['bball-playoff-picture'] },
            { label: 'Teams Tonight', path: '/teams/tonight', leagues: ['nba'], flags: ['bball-team-tonight'] },
            { label: 'Projected Box Scores', path: '/projections', leagues: ['nba'], flags: ['bball-projected-box'] },
            { label: 'Projected Minutes', path: '/players/minutes', leagues: ['nba'], flags: ['bball-league-minutes'] },
            { label: 'Playoffs', path: '/series', leagues: PRO, flags: ['bball-series'] },
            { label: 'Tournaments', path: '/tournaments', leagues: COLLEGE, flags: ['bball-series'] },
            { label: 'NBA Cup', path: '/cup', leagues: ['nba'], flags: ['bball-nba-cup'], cup: true },
            { label: 'Conferences', path: '/conferences', leagues: COLLEGE, flags: ['bball-conferences'] },
            { label: 'Best Games', path: '/best-games', flags: ['bball-best-games'] },
        ] }],
    },
    tools: {
        label: 'Tools',
        sections: [{ items: [
            { label: 'Compare Players', path: '/players/compare', flags: ['bball-compare'] },
            { label: 'Player Table', path: '/players/table', leagues: PRO, flags: ['bball-player-table'] },
            { label: 'Compare Teams', path: '/teams/compare', flags: ['bball-team-compare'] },
            { label: 'Lineup Finder', path: '/lineups/find', flags: ['bball-lineup-finder'] },
            { label: 'Lineup Builder', path: '/lineups/build', leagues: ['nba'], flags: ['bball-lineup-builder'] },
            { label: 'Trade Builder', path: '/teams/trade', leagues: ['nba'], flags: ['bball-trade-builder'] },
            { label: 'Shot Charts', path: '/shots', flags: ['bball-league-shots'] },
            { label: 'Scatter Plot', path: '/scatter' },
            // a season tool, like football's Playoff Projection: under Tools (Nov 17 decisions, #394)
            { label: 'Bracketology', path: '/bracketology', leagues: COLLEGE, flags: ['bball-bracketology'] },
        ] }],
    },
};

/** A menu as `league` shows it: the entries whose league, flags and Cup window hold, and only the sections left with one. */
export function navMenu(league: BasketballLeague, menu: NavMenu, enabled: (flag: string) => boolean, cupWindow: boolean): NavSection[] {
    return menu.sections
        .map((s) => ({ ...s, items: s.items.filter((i) => (!i.leagues || i.leagues.includes(league)) && (i.flags ?? []).every(enabled) && (!i.cup || cupWindow)) }))
        .filter((s) => s.items.length > 0);
}

/** The league's pages: the top row, then the menu entries whose flags `enabled` turns on. Without it, those no flag gates (the
 *  hub's index); the sitemap passes the public states. The Cup's entry comes and goes with its window, so it is never here. */
export function basketballPages(league: BasketballLeague, enabled: (flag: string) => boolean = () => false): MenuItem[] {
    const open = Object.values(BASKETBALL_NAV).flatMap((m) => navMenu(league, m, enabled, false)).flatMap((s) => s.items);
    return [...BASKETBALL[league].headerMenu, ...open.map(({ label, path }) => ({ label, path }))];
}

export const BASKETBALL: Record<BasketballLeague, BasketballConfig> = {
    nba: {
        league: 'nba',
        gamesSource: NBA_GAMES_SOURCE,
        statsLeagueId: '00',
        regularGameIdPrefix: '002',
        statsSourceLabel: 'stats.nba.com',
        regulation: [{ from: 0, periods: 4, kind: 'quarter', periodMinutes: 12 }],
        overtimeMinutes: 5,
        seasonLabelStyle: 'span',
        firstScoreboardDay: '1997-10-01',
        scoreboardTimeZone: 'America/New_York',
        // the NBA board refreshes every minute all year (utils/config.ts NBA_SCOREBOARD_REFRESH; a test pins they agree)
        scoreboardRefresh: 60,
        darkLogo: { kind: 'abbr', logoLeague: 'nba', abbrs: NBA_DARK_LOGO_ABBRS },
        wpModelNote: "The current NBA model uses score margin, time remaining and pregame win probability. Archived games may show probabilities from an earlier model.",
        featuredTeam: { statsTeamId: NETS_TEAM_ID, espnTeamId: 17, menuLabel: 'Nets', tricode: netsTricode },
        // court.ts draws the 1997-98-on line (seasonRange.ts: 1996-97's 22 ft line is not drawn, and is not listed)
        courts: [{ from: 1998, court: COURT }],
        // every NBA team id is in every listed season (the pickers list them all, as before)
        teams: { all: TEAMS, byEspnId: teamByEspnId, inSeason: teamInSeason, franchiseOf, seasonsOf: (id) => (teamById(id) ? LEAGUES.nba.seasons : undefined) },
        landing: 'featured-team',
        headerMenu: TOP_ROW,
        shotDashboards: 'stats-api',
        regularSeasonGames: () => NBA_SEASON_GAMES,
        pronoun: 'his',
        leaderBars: () => NBA_LEADER_BARS,
    },
    wnba: {
        league: 'wnba',
        boxMinutesFrom: 2003,
        gamesSource: { apiBase: 'https://data.sportsdataverse.org/v1/wnba', schema: 'wnba', namespace: 'wnba-games' },
        statsLeagueId: '10',
        // stats.wnba.com regular-season game ids start 102 (playoffs 104): wnba_stats shots_2026, checked 2026-10-12
        regularGameIdPrefix: '102',
        statsSourceLabel: 'stats.wnba.com',
        // two 20-minute halves through 2005, four 10-minute quarters from 2006 (sdv-py nba_game_page _QUARTERS_FROM)
        regulation: [
            { from: 0, periods: 2, kind: 'half', periodMinutes: 20 },
            { from: 2006, periods: 4, kind: 'quarter', periodMinutes: 10 },
        ],
        overtimeMinutes: 5,
        seasonLabelStyle: 'year',
        // ESPN's cdn board has real finals from 2002-05-25; earlier days are TBD (1997) or frozen 'in progress' (1998-2001)
        firstScoreboardDay: '2002-05-25',
        scoreboardTimeZone: 'America/New_York',
        scoreboardRefresh: 60,
        // D22: keyed by ESPN id (ESPN serves WNBA logos only by abbreviation, and old boards spell WAS / TUL / NYL)
        darkLogo: { kind: 'idKeyed', logoLeague: 'wnba', abbrById: WNBA_LOGO_ABBR, logoId: wnbaLogoId },
        // D21/D37: only what sdv-py records (nba_prediction_constants.py: the artifact; the 2024 fit of the pregame home edge)
        wpModelNote: "Game on Paper's WNBA in-game model (sdv-py wnba_in_game_wp.ubj): score margin, time remaining, the pregame prior and possession. The pregame home edge was fitted on 220 of 264 2024 WNBA games.",
        featuredTeam: null,
        // plan #3 Task 5's eras (sdv-db WNBA_COURTS), split at the restricted-area adoption season it records (D32, R5)
        courts: splitAtRestrictedArea(
            [{ from: 1997, court: WNBA_COURT_1997 }, { from: 2004, court: WNBA_COURT_2004 }, { from: 2013, court: WNBA_COURT }],
            WNBA_RESTRICTED_AREA,
        ),
        teams: { all: WNBA_TEAMS, byEspnId: wnbaTeamByEspnId, inSeason: wnbaTeamInSeason, franchiseOf: wnbaFranchiseOf, seasonsOf: wnbaSeasonsOf },
        // pages/wnba/index.astro: the season's teams index with links to the scoreboard and the shooting pages
        landing: 'teams-index',
        // no featured-team entry (spec §3.4); /teams here is what turns on team links and sitemap team pages (hasTeamPages)
        headerMenu: TOP_ROW,
        shotDashboards: 'stats-api',
        regularSeasonGames: wnbaSeasonGames,
        pronoun: 'her',
        leaderBars: wnbaLeaderBars,
        // D29 / R22: stats.wnba.com's hoop-centre placeholder, 1997-through only (sdv-db's located predicate, same bound)
        placeholderLocation: { x: 0, y: 0, through: 2010 },
    },
    mbb: {
        league: 'mbb',
        gamesSource: { apiBase: 'https://data.sportsdataverse.org/v1/mbb', schema: 'mbb', namespace: 'mbb-games' },
        statsLeagueId: null,
        regularGameIdPrefix: null,
        // the college shot dashboards' provider (plan #9); the game page's shot chart is ESPN's
        statsSourceLabel: 'stats.ncaa.org',
        // two 20-minute halves in every season (spec §3.1; every 2002-2026 schedule row has format_regulation_periods 2)
        regulation: [{ from: 0, periods: 2, kind: 'half', periodMinutes: 20 }],
        overtimeMinutes: 5,
        seasonLabelStyle: 'span',
        // ESPN's cdn board has finals from 2002-11-14; every earlier day of that autumn is empty
        firstScoreboardDay: '2002-11-14',
        scoreboardTimeZone: 'America/New_York',
        scoreboardRefresh: 60,
        // ncaa/500-dark/<espn id>.png is 200 for every D-I team (2026-10-18): the id is the key (D22), no abbreviation map
        darkLogo: { kind: 'id', logoLeague: 'ncaa', league: 'mbb' },
        // D21/D37 (R13): only what sdv-py records — the artifact (sportsdataverse/mbb/models/mbb_in_game_wp.ubj), the training
        // sentence (mbb_game_predict.py:122-124) and the five features of in_game_features (none of them the period)
        wpModelNote: "Game on Paper's men's college basketball in-game model (sdv-py mbb_in_game_wp.ubj, trained on the season before the pregame gate season; it does not use the period as a feature).",
        featuredTeam: null,
        courts: NCAA_COURTS,
        // seasonsOf keeps the TeamModule contract; the MBB season pickers read memberSeasonsOf (the member table) first
        teams: { all: MBB_TEAMS, byEspnId: mbbTeamByEspnId, inSeason: mbbTeamInSeason, franchiseOf: mbbFranchiseOf, seasonsOf: mbbSeasonsOf },
        // pages/mbb/index.astro: the season's teams by conference with links to the scoreboard and the shooting pages
        landing: 'teams-index',
        // no featured-team entry (spec §3.4); /teams here turns on team links and sitemap team pages (hasTeamPages)
        headerMenu: TOP_ROW,
        shotDashboards: 'ncaa',
        regularSeasonGames: mbbSeasonGames,
        pronoun: 'his',
        // D31: 3 FGA / 2 3PA per game in the leaders' window (college teams take ~0.66 of an NBA team's FGA per game)
        leaderBars: mbbLeaderBars,
        // ESPN's cdn reads the singular `group=`: none = the Top 25 board, 50 = all of Division I (probe, Decision 1)
        scoreboardGroups: { default: 'top25', all: '50', conferences: MBB_CONFERENCES },
        espnRimPlaceholder: true,
        // sdv-py load_ncaa_mbb_shots floor: stats.ncaa.org shot charts exist from 2018-19 (the scoreboard keeps 2003-2026)
        shotFirstSeason: 2019,
        // D25: plan #7's season line is box-score based and its pie is NULL
        hidePie: true,
        // D26, measured (plans/2026-10-11-mbb-shots-gop.md, Measured facts; Task 2's leaders_window_rows.json): any 49-day window
        // of player games holds at most 43,835 rows (2022), under the 50,000 cap; a 20-game window needs ~120 days of games
        leadersRead: { days: 49, windows: [5, 10] },
        // the member table's last season; memberSeasons.test.ts ties it, these ids and MBB_LAST_KNOWN_SEASON together
        currentMembers: { season: MBB_MEMBER_SEASONS_THROUGH, ids: MBB_MEMBERS_2027 },
        memberSeasons: { through: MBB_MEMBER_SEASONS_THROUGH, seasons: MBB_MEMBER_SEASONS },
        // D44 (R6): regular season + postseason games, measured (games_in_scope.json); plan #9 wires rankMins / the scatter bar to it
        gamesInScope: mbbGamesInScope,
        // D39: hoopR-mbb-data has lined games in every season 2013-2023 and none before (lines_by_season.json); 2024-2026 lack
        // them in the release although ESPN has them (D33, the hoopR-mbb-data issue of Task 7)
        linesFromSeason: 2013,
        // D36: a full D-I day (199 games on 2024-11-04) is one page, sectioned by status (scoreboardBudget.test.ts holds its size)
        scoreboardGrouping: 'status',
    },
    wbb: {
        league: 'wbb',
        gamesSource: { apiBase: 'https://data.sportsdataverse.org/v1/wbb', schema: 'wbb', namespace: 'wbb-games' },
        statsLeagueId: null,
        regularGameIdPrefix: null,
        // the college shot dashboards' provider (plan #11); the game page's shot chart is ESPN's
        statsSourceLabel: 'stats.ncaa.org',
        // two 20-minute halves through 2014-15, four 10-minute quarters from 2015-16 (season 2016): every wehoop-wbb-data schedule
        // row 2003-2015 has format_regulation_periods 2 and every row 2016-2027 has 4; sdv-py nba_game_page _QUARTERS_FROM["wbb"]
        regulation: [
            { from: 0, periods: 2, kind: 'half', periodMinutes: 20 },
            { from: 2016, periods: 4, kind: 'quarter', periodMinutes: 10 },
        ],
        overtimeMinutes: 5,
        seasonLabelStyle: 'span',
        // ESPN's cdn board has finals from 2002-11-10 (OU @ TENN, TTU @ LT); every earlier day of that autumn is empty
        firstScoreboardDay: '2002-11-10',
        scoreboardTimeZone: 'America/New_York',
        scoreboardRefresh: 60,
        // ncaa/500-dark/<espn id>.png is 200 for all 370 ids (2026-10-19): the id is the key (D22)
        darkLogo: { kind: 'id', logoLeague: 'ncaa', league: 'wbb' },
        // D21/D37: only what sdv-py records — the artifact (mbb_prediction_constants.py "womens": wbb_in_game_wp.ubj), the training
        // sentence (mbb_game_predict.py:122-124, which wbb_game_predict.py reuses) and in_game_features (no period feature)
        wpModelNote: "Game on Paper's women's college basketball in-game model (sdv-py wbb_in_game_wp.ubj, trained on the season before the pregame gate season; it does not use the period as a feature).",
        featuredTeam: null,
        courts: NCAA_W_COURTS,
        teams: { all: WBB_TEAMS, byEspnId: wbbTeamByEspnId, inSeason: wbbTeamInSeason, franchiseOf: wbbFranchiseOf, seasonsOf: wbbSeasonsOf },
        // pages/wbb/index.astro: every program of the season by conference (D38), with links to the scoreboard and the shooting pages
        landing: 'teams-index',
        // no featured-team entry (spec §3.4); /teams here turns on team links and sitemap team pages (hasTeamPages)
        headerMenu: TOP_ROW,
        shotDashboards: 'ncaa',
        regularSeasonGames: wbbSeasonGames,
        pronoun: 'her',
        // D31: 3 FGA / 2 3PA per game in the leaders' window (WBB teams take ~0.66 of an NBA team's FGA per game)
        leaderBars: wbbLeaderBars,
        // ESPN's women's cdn board reads the singular `group=` like the men's: none = Top 25, 50 = all of D-I (Decision 1)
        scoreboardGroups: { default: 'top25', all: '50', conferences: WBB_CONFERENCES },
        espnRimPlaceholder: true,
        // sdv-py load_ncaa_wbb_shots floor: stats.ncaa.org shot charts from 2018-19 (the scoreboard keeps 2003-2026)
        shotFirstSeason: 2019,
        // D25: plan #7's season line is box-score based and its pie is NULL
        hidePie: true,
        // D26, measured (plans/2026-10-11-wbb-shots-gop.md, Measured facts; Task 2's leaders_window_rows.json): any 49-day window
        // (inclusive dates) of WBB player games holds at most 40,983 rows, under the 50,000 cap
        leadersRead: { days: 49, windows: [5, 10] },
        // D38 + D43/D47: the 2026-27 members (363: the six reclassifiers and West Florida in, Saint Francis out; BB-D29); plan #9's sitemap loop and current-season links read
        // it. The member table's last season (R-S4); memberSeasons.test.ts ties it, these ids and WBB_LAST_KNOWN_SEASON together
        currentMembers: { season: WBB_MEMBER_SEASONS_THROUGH, ids: WBB_MEMBERS_2027 },
        memberSeasons: { through: WBB_MEMBER_SEASONS_THROUGH, seasons: WBB_MEMBER_SEASONS },
        // D44 (R6): regular season + postseason games, measured (games_in_scope.json)
        gamesInScope: wbbGamesInScope,
        // D39 (R12): ESPN's WBB summaries carry lines from 2025-26 only (Decision 8's sample)
        linesFromSeason: 2026,
        // D36 (R11): a D-I day on one page in live / upcoming / final sections (plan #8's Task 6b)
        scoreboardGrouping: 'status',
    },
};

export function basketball(league: League | undefined | null): BasketballConfig {
    if (!isBasketball(league)) throw new Error(`not a basketball league: ${String(league)}`);
    return BASKETBALL[league];
}

/** The Data API schema behind the shot dashboards: the league's own LEAGUES source (nba_stats for the NBA). */
export function statsSourceOf(league: BasketballLeague): SdvSource | null {
    return BASKETBALL[league].shotDashboards === 'none' ? null : leagueSource(league);
}

const plain = (e: RegulationEra): Regulation => ({ periods: e.periods, kind: e.kind, periodMinutes: e.periodMinutes });

/**
 * A game's regulation. `dataPeriods` is the game's own count (schedule `format_regulation_periods`, ESPN
 * `format.regulation.periods`) and wins when the league has an era of that shape (WBB/WNBA halves vs quarters);
 * anything else -- junk, or a shape the league never played (an NBA "2") -- keeps the era `season` is in.
 */
export function pickRegulation(eras: readonly RegulationEra[], season: number | null | undefined, dataPeriods?: unknown): Regulation {
    const s = season == null ? NaN : Number(season);
    const byYear = [...eras].reverse().find((e) => Number.isNaN(s) || s >= e.from) ?? eras[0];
    const n = dataPeriods == null || dataPeriods === '' ? NaN : Number(dataPeriods);
    if (!(n === 2 || n === 4) || n === byYear.periods) return plain(byYear);
    const same = [...eras].reverse().find((e) => e.periods === n);
    if (!same) console.warn(`basketball: data says ${n} regulation periods, a shape this league never played; keeping ${byYear.periods}`);
    return plain(same ?? byYear);
}

export function regulationFor(league: BasketballLeague, season: number | null | undefined, dataPeriods?: unknown): Regulation {
    return pickRegulation(BASKETBALL[league].regulation, season, dataPeriods);
}

export function courtFor(league: BasketballLeague, season: number | null | undefined): Court {
    const eras = BASKETBALL[league].courts;
    const s = season == null ? NaN : Number(season);
    return ([...eras].reverse().find((e) => Number.isNaN(s) || s >= e.from) ?? eras[0]).court;
}

/** D29 / R22: the league's placeholder shot location in `season`, or null (after its `through`, or a league without one). */
export function placeholderFor(league: BasketballLeague, season: number): PlaceholderLocation | null {
    return placeholderAt(BASKETBALL[league].placeholderLocation, season);
}

/**
 * D32: a league's line eras split at the season it adopted the restricted-area arc. Before it the arc is neither drawn nor
 * zoned (restrictedRadius 0); from it, the recorded radius. A court that already carries that radius is kept as is, so an
 * era that starts after adoption keeps its own constant (courtFor(...) === WNBA_COURT).
 */
export function splitAtRestrictedArea(lines: readonly CourtEra[], ra: { readonly from: number; readonly radius: number }): CourtEra[] {
    const froms = [...new Set([...lines.map((e) => e.from), ra.from])].sort((a, b) => a - b);
    return froms.map((from) => {
        const line = lines.filter((e) => e.from <= from).slice(-1)[0].court;
        const restrictedRadius = from >= ra.from ? ra.radius : 0;
        return { from, court: line.restrictedRadius === restrictedRadius ? line : { ...line, restrictedRadius } };
    });
}

/** '2025-26' (span) or '2025' (year) for a season's END year. */
export function seasonLabelFor(league: BasketballLeague, endYear: number): string {
    return BASKETBALL[league].seasonLabelStyle === 'span' ? seasonLabel(endYear) : String(endYear);
}

/**
 * The seasons a league's season pages list, oldest first: `LEAGUES[league].seasons`, from `shotFirstSeason` on where the
 * league sets one. Any other `?season=` falls back to the last of these (resolveBasketballSeason), so it is also the
 * set of `?season=` URLs that are real pages -- the player sitemaps list these and no other.
 */
export function listedSeasons(league: BasketballLeague): number[] {
    const first = BASKETBALL[league].shotFirstSeason;
    // the NBA's getter is range(FIRST_SEASON, LAST_KNOWN_SEASON) == siteSeasons(); a league with shotFirstSeason lists its dashboard seasons only
    return first === undefined ? LEAGUES[league].seasons : LEAGUES[league].seasons.filter((s) => s >= first);
}

/** A league has team pages exactly when its Header lists Teams; until then nothing links to /<league>/team/<id>. */
export function hasTeamPages(league: BasketballLeague): boolean {
    return BASKETBALL[league].headerMenu.some((m) => m.path === '/teams');
}

/**
 * D33/D39: the header's words for a game without a line. Only an ingested final (Data API) of a season ESPN publishes lines for
 * says "No line in the warehouse"; the processor reads ESPN's own summary, so its "No line" is ESPN's.
 */
export function noLineText(league: BasketballLeague, season: number | null, source: 'processor' | 'data_api'): 'No line' | 'No line in the warehouse' {
    const from = BASKETBALL[league].linesFromSeason;
    return from !== undefined && source === 'data_api' && season != null && season >= from ? 'No line in the warehouse' : 'No line';
}

/** The 82 games the shipped NBA bars (100 FGA, 50 3PA) were set for. */
const NBA_SEASON_GAMES = 82;

/** A season's rank / scatter bars: the NBA's per-game rate over this league-season's games (the NBA: 100 / 50 always). */
export function rankMins(league: BasketballLeague, season: number): RankMins {
    // D44 (R6): a league whose dashboards include the postseason scales by its games in scope (plan #8's gamesInScope);
    // the NBA and WNBA have none, so their bars are unchanged
    const cfg = BASKETBALL[league];
    const g = (cfg.gamesInScope ?? cfg.regularSeasonGames)(season);
    return { fga: Math.round((RANK_MIN.fga * g) / NBA_SEASON_GAMES), fg3a: Math.round((RANK_MIN.fg3a * g) / NBA_SEASON_GAMES) };
}

/**
 * BB-G10 (Q30): the scatter's impact-axes bar, offensive possessions over a full regular season (82 NBA / 44 WNBA games),
 * scaled by the season's games like the FGA bar. About a 10th man's share of his team's possessions: in 2025-26 a team's
 * median 10th man had 2,094 (NBA) and 678 (WNBA) and a team about 8,100 / 3,500, so 2,000 / 800 keep 286 NBA and 136
 * WNBA players, about nine a team. The same bar as the leaderboards' Impact qualifier.
 * College ('bball-college-impact-scatter', ACC-2026-0366): 450 over the season's games in scope (33 MBB / 32 WBB in
 * 2025-26), scaled like the college FGA bar (rankMins). In 2025-26 ncaa_rapm's median team had 2,150 (MBB) / 2,167 (WBB)
 * offensive possessions and its 9th man 470 / 454, so 450 keeps 3,154 / 3,056 D-I players, eight or nine a team.
 */
const IMPACT_MIN_OFF_POSS: Record<BasketballLeague, { poss: number; games: number }> = {
    nba: { poss: 2000, games: NBA_SEASON_GAMES }, wnba: { poss: 800, games: 44 }, mbb: { poss: 450, games: 33 }, wbb: { poss: 450, games: 32 },
};
export function impactPossMin(league: BasketballLeague, season: number): number {
    const bar = IMPACT_MIN_OFF_POSS[league];
    const cfg = BASKETBALL[league];
    return Math.round((bar.poss * (cfg.gamesInScope ?? cfg.regularSeasonGames)(season)) / bar.games);
}

export interface IslandLeagueProps { highlight?: string | null; minFga?: number; pronoun?: Pronoun; leaderBars?: LeaderBars }
/**
 * The league props the scatter, leaders and player islands take, minus every one equal to the island's own default (the
 * NBA's: 'Nets', 100, 'his', 5 / 3), so the NBA's serialized island props stay byte-identical (plan #4's islandPeriodProps rule).
 */
export function islandLeagueProps(league: BasketballLeague, season: number): IslandLeagueProps {
    const cfg = BASKETBALL[league];
    const highlight = cfg.featuredTeam?.menuLabel ?? null;
    const { fga } = rankMins(league, season);
    const bars = cfg.leaderBars(season);
    return {
        ...(highlight === 'Nets' ? {} : { highlight }),
        ...(fga === RANK_MIN.fga ? {} : { minFga: fga }),
        ...(cfg.pronoun === 'his' ? {} : { pronoun: cfg.pronoun }),
        ...(bars.fga === NBA_LEADER_BARS.fga && bars.fg3a === NBA_LEADER_BARS.fg3a ? {} : { leaderBars: bars }),
    };
}
