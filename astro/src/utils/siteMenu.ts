/**
 * The regrouped menu ('site-menu', owner 2026-12-30): five sections in every league, plus Rosters for college football. Each
 * entry is a hub, one line in the menu that opens its first tab; the hub's other pages are tabs across the top of each of
 * them (components/SiteMenuTabs.astro). Every page is on /pages too (components/SiteMenuPages.astro).
 *
 * The rules a change keeps (test/siteMenu.test.ts): at most MAX_HUBS hubs a section, a hub's free pages before its Plus ones,
 * and every page of a league in exactly one hub. A tab is listed while its flags are on for this viewer's menu, so opening a
 * page opens its place here, and a hub left with none goes.
 */
import { CHAMPIONS_FLAG } from './champions';
import { METRIC_YEAR } from './constants';
import { BBALL_PLUS_FLAGS } from './features';
import { GAME_WATCH_FLAG } from './gameWatchFlag';
import { LEAGUES, type League } from './league';

export interface SiteTab {
    label: string;
    /** the league-relative page, with the query that picks its view; {year} is the metrics season */
    path: string;
    flags?: readonly string[];
    leagues?: readonly League[];
    /** the NBA Cup, listed in its window only */
    cup?: true;
}
export interface SiteHub {
    label: string;
    /** what the page is, when the label alone does not say; a hub of several pages is described by them (hubNote) */
    note?: string;
    tabs: readonly SiteTab[];
}
export interface SiteSection { label: string; hubs: readonly SiteHub[] }

export const SITE_MENU_FLAG = 'site-menu';
export const MAX_HUBS = 7;
export const PAGES_PATH = '/pages';
/** Opened by more than one flag (utils/predictions.ts predictionTrackerPublic), so the menu's `opens` decides it. */
export const PREDICTIONS_PATH = '/predictions';

const CFB: readonly League[] = ['cfb'];
const NFL: readonly League[] = ['nfl'];
const NBA: readonly League[] = ['nba'];
const PROS: readonly League[] = ['nba', 'wnba'];
const COLLEGE: readonly League[] = ['mbb', 'wbb'];

const tab = (label: string, path: string, flags?: string | readonly string[], leagues?: readonly League[]): SiteTab =>
    ({ label, path, flags: typeof flags === 'string' ? [flags] : flags, leagues });
/** A hub of one page, so no tab row. */
const page = (label: string, path: string, flags?: string | readonly string[], leagues?: readonly League[], note?: string): SiteHub =>
    ({ label, note, tabs: [tab(label, path, flags, leagues)] });

const GUIDES: SiteHub = { label: 'Guides and glossary', tabs: [
    tab('Glossary', '/glossary'), tab('Guides', '/guides', 'guides', ['cfb', 'nfl']), tab('Every metric', '/metrics', 'metric-pages', ['cfb', 'nfl']),
    tab('Methods', '/methods', 'bball-methods', [...PROS, ...COLLEGE]), tab('Data and sources', '/data-sources'), tab('Changelog', '/changelog'),
] };
const ALL_PAGES = page('All pages', PAGES_PATH, undefined, undefined, 'Every page in one list, with a filter');

const FOOTBALL: readonly SiteSection[] = [
    { label: 'Scores', hubs: [
        page('Scoreboard', '/'),
        page('Live games', '/watch', GAME_WATCH_FLAG, undefined, 'Up to six games on one page'),
        page('TV schedule', '/tv', 'football-tv-grid'),
        page('Best games', '/best-games', 'football-best-games'),
        page('Daily games', '/play', 'cfb-daily-games', CFB, 'Guess the player or the team'),
    ] },
    { label: 'Teams', hubs: [
        { label: 'Team stats', tabs: [
            tab('Net', '/year/{year}/teams/differential'), tab('Offense', '/year/{year}/teams/offensive'), tab('Defense', '/year/{year}/teams/defensive'),
            tab('Special teams', '/leaders/special-teams?season={year}', 'special-teams-leaders'), tab('Offense styles', '/styles', 'cfb-team-styles', CFB), tab('Week by week', '/tendencies', 'football-weekly-tendencies'),
            tab('All-time', '/leaders/teams', 'team-leaders'),
        ] },
        page('Find a team', '/teams'),
        { label: 'Compare teams', tabs: [
            tab('Side by side', '/teams/compare', 'team-compare'), tab('Series history', '/series', 'team-series'), tab('Rivalries', '/rivalries', 'cfb-rivalries', CFB),
        ] },
        { label: 'Matchups', tabs: [
            tab('Builder', '/game/matchup'), tab('Starters', '/field-matchup', 'cfb-field-matchup', CFB), tab('Run and pass', '/battles', 'cfb-unit-battles', CFB),
        ] },
        { label: 'Coaches', tabs: [
            tab('Fourth downs', '/year/{year}/coaches/fourth-downs', 'coaches'), tab('Pace', '/year/{year}/coaches/pace', 'coaches'),
            tab('Coordinators', '/coordinators', 'nfl-coordinators', NFL), tab('Above expected', '/head-coaches', 'cfb-coach-wins', CFB),
            tab('Careers', '/coaches/pace', 'coaches'), tab('Records', '/head-coaches/records', 'cfb-coach-records', CFB), tab('Compare', '/head-coaches/compare', 'cfb-coach-compare', CFB),
            tab('Last three seasons', '/head-coaches/recent', 'cfb-coach-recent', CFB), tab('Hot seat', '/head-coaches/hot-seat', 'cfb-coach-hot-seat', CFB),
        ] },
        { label: 'Conferences', tabs: [
            tab('Ladder', '/conferences', 'cfb-conference-ladder', CFB), tab('Title paths', '/conferences/paths', 'cfb-title-paths', CFB),
            tab('Membership history', '/conferences/history', 'cfb-conference-history', CFB),
        ] },
    ] },
    { label: 'Players', hubs: [
        { label: 'Player stats', tabs: [
            tab('Passing', '/year/{year}/players/passing'), tab('Rushing', '/year/{year}/players/rushing'), tab('Receiving', '/year/{year}/players/receiving'),
            tab('Next Gen Stats', '/year/{year}/ngs/passing', 'nfl-ngs', NFL), tab('All-time', '/all-time/players/passing', 'all-time-leaderboards'),
        ] },
        page('Players by position', '/players/positions/qb', 'cfb-player-lists', CFB),
        page('Compare players', '/players/compare', 'player-compare'),
        { label: 'Form and role changes', tabs: [
            tab('Movers', '/movers', 'cfb-movers', CFB), tab('Role changes', '/roles', 'cfb-role-changes', CFB),
            tab('Position rooms', '/rooms', 'cfb-position-rooms', CFB), tab('Hot and cold', '/year/{year}/form', 'form', CFB),
        ] },
        page('Hot and cold', '/year/{year}/form', 'form', NFL, 'Who is above or below their norm lately'),
        { label: 'Awards and records', tabs: [
            tab('Honors', '/honors', 'cfb-honors', CFB), tab('Records', '/records', 'cfb-game-records', CFB), tab('Milestones', '/milestones', 'cfb-milestones', CFB),
        ] },
    ] },
    { label: 'Season', hubs: [
        { label: 'Rankings', tabs: [tab('Top 25', '/rankings', undefined, CFB), tab('Build your own', '/rankings/build', 'cfb-rank-builder', CFB)] },
        page('Power rankings', '/rankings', 'rankings-analytics', NFL),
        { label: 'Standings', tabs: [tab('Standings', '/standings'), tab('Bowl eligibility', '/bowl-eligibility', 'cfb-bowl-eligibility', CFB)] },
        page('Playoff picture', '/playoff-picture', 'nfl-playoff-picture', NFL),
        { label: 'Playoff', tabs: [
            tab('Projection', '/playoff', 'playoff-projection', CFB), tab('Pick a bracket', '/playoff/pick', 'cfb-bracket-picker', CFB),
            tab('Other formats', '/playoff/formats', 'cfb-playoff-formats', CFB), tab('History', '/playoff/history', 'cfb-playoff-history', CFB),
        ] },
        { label: 'Schedules', tabs: [
            tab('Strength', '/schedule-strength', 'cfb-schedule-strength', CFB), tab('Swap schedules', '/schedule-swap', 'cfb-schedule-swap', CFB),
            tab('Travel and rest', '/travel', 'cfb-travel', CFB),
        ] },
        { label: 'Projections and lines', tabs: [
            tab('Prediction results', PREDICTIONS_PATH, undefined, CFB), tab('Lines', '/lines', 'cfb-line-board', CFB),
            tab('Against the spread', '/against-the-spread', 'cfb-betting-record', CFB), tab('Win totals', '/win-totals', 'cfb-win-totals', CFB),
            tab('Yards', '/yards', 'cfb-yards-projections', CFB),
        ] },
        page('Prediction tracker', PREDICTIONS_PATH, undefined, NFL),
        { label: 'Past seasons', tabs: [tab('Champions', '/history/champions', CHAMPIONS_FLAG), tab('Every year', `${PAGES_PATH}#seasons`)] },
    ] },
    { label: 'Rosters', hubs: [
        page('Availability reports', '/availability', 'cfb-availability', CFB, 'Who is listed out or questionable'),
        { label: 'Transfer portal', tabs: [tab('Totals', '/portal', 'cfb-portal-totals', CFB), tab('Classes', '/transfers', 'cfb-transfer-classes', CFB)] },
        { label: 'Recruiting', tabs: [
            tab('Hometowns', '/hometowns', 'cfb-hometowns', CFB), tab('High schools', '/high-schools', 'cfb-high-schools', CFB),
            tab('Freshman classes', '/recruiting', 'cfb-freshman-classes', CFB),
        ] },
        { label: 'Roster make-up', tabs: [
            tab('Overview', '/rosters', 'cfb-roster-board', CFB), tab('Talent and results', '/talent', 'cfb-talent-results', CFB),
            tab('Continuity', '/continuity', 'cfb-roster-continuity', CFB),
        ] },
        { label: 'NFL draft', tabs: [tab('Stay or go', '/stay-or-go', 'cfb-stay-or-go', CFB), tab('Past picks', '/draft', 'cfb-draft-pipeline', CFB)] },
    ] },
    { label: 'Tools', hubs: [
        { label: 'Charts', tabs: [
            tab('National trends', '/charts/trends'), tab('Builder', '/charts/builder'), tab('Team EPA', '/charts/team-epa', 'team-epa-timeline'), tab('League', '/charts/league', 'league-multiples'),
        ] },
        { label: 'Finders', tabs: [
            tab('Player seasons', '/search/seasons', 'stat-search'), tab('Team seasons', '/search/team-seasons', 'team-season-finder'),
            tab('Games', '/games/find', 'game-finder'),
        ] },
        { label: 'Maps and what-ifs', tabs: [
            tab('Stadiums', '/stadiums', 'cfb-stadiums', CFB), tab('Territory', '/territory', 'cfb-territory', CFB), tab('Realignment', '/realignment', 'cfb-realignment', CFB),
            tab('Kneel down clock', '/kneel', 'football-kneel-out', CFB),
        ] },
        { label: 'Build a team', tabs: [
            tab('All-America ballot', '/ballot', 'cfb-award-ballot', CFB), tab('All-time roster', '/all-time-roster', 'cfb-all-time-roster', CFB),
        ] },
        GUIDES,
        ALL_PAGES,
    ] },
];

const LB = 'bball-leaderboards-v2';
const board = (label: string, query: string, more: readonly string[] = [], leagues?: readonly League[]): SiteTab =>
    tab(label, `/leaderboards?board=${query}`, [LB, ...more], leagues);
const BASKETBALL: readonly SiteSection[] = [
    { label: 'Scores', hubs: [
        page('Scoreboard', '/scoreboard'),
        page('The Daily', '/daily', 'bball-daily', PROS, 'Last night in one page'),
        page('Teams tonight', '/teams/tonight', ['bball-team-tonight', 'bball-current-impact'], NBA),
        page('Projected box scores', '/projections', 'bball-projected-box', NBA),
        page('Projected minutes', '/players/minutes', 'bball-league-minutes', NBA),
        page('Best games', '/best-games', 'bball-best-games'),
    ] },
    { label: 'Teams', hubs: [
        { label: 'Team stats', tabs: [
            board('Ratings', 'teams&group=ratings'), board('Four factors', 'teams&group=factors'), board('Strength', 'teams&group=strength'), board('Game flow', 'teams&group=flow'),
        ] },
        page('Find a team', '/teams'),
        page('Compare teams', '/teams/compare', 'bball-team-compare'),
        { label: 'Team trends', tabs: [
            tab('Season wall', '/teams/wall', 'bball-season-wall'), tab('Who plays when', '/teams/rotation', 'bball-rotation-minutes'), tab('Who sets up whom', '/teams/networks', 'bball-networks'), tab('Best and worst games', '/teams/range', 'bball-team-range'),
            tab('Against the spread', '/teams/betting', 'bball-betting-record'), tab('History', '/teams/history', 'bball-team-history'), tab('Without garbage time', '/teams/garbage-time', 'bball-garbage-free'),
        ] },
        { label: 'Lineups', tabs: [
            tab('Finder', '/lineups/find', 'bball-lineup-finder'), tab('Builder', '/lineups/build', ['bball-lineup-builder', 'bball-current-impact'], NBA), board('Leaderboard', 'lineups'),
        ] },
        { label: 'Coaches', tabs: [
            tab('Records', '/coaches', 'bball-coaches', PROS), tab('Records', '/coaches', 'bball-college-coaches', COLLEGE),
            tab('Staff', '/coaches/staff', 'bball-coach-staff', PROS), tab('Timeout habits', '/teams/timeouts?view=coaches', 'bball-timeout-habits', NBA),
        ] },
        page('Conferences', '/conferences', 'bball-conferences', COLLEGE),
    ] },
    { label: 'Players', hubs: [
        { label: 'Player stats', tabs: [
            board('Impact', 'impact', [], PROS), tab('Blended rating', '/players/rating', 'bball-blended-rating', COLLEGE), tab('Ranks', '/players/ranks', 'bball-player-rank-table'), tab('Skill scores', '/players/skills', 'bball-skills', NBA),
            tab('Shot defense', '/players/shot-defense', 'bball-shot-defense', NBA),
            tab('Multi-year impact', '/players/multi-year', 'bball-multi-year-impact', NBA),
            tab('Career', '/all-time/players/pts', 'bball-all-time'), board('Impact', 'impact', [], COLLEGE),
            tab('Ratings by date', '/players/ratings', ['bball-past-ratings', 'bball-current-impact'], NBA), tab('Ratings by date', '/players/ratings', ['bball-past-ratings', 'wnba-current-impact'], ['wnba']),
            board('Wins above replacement', 'value', ['bball-war-boards']), board('Shot making', 'poe', ['bball-war-boards']),
        ] },
        page('Find a player', '/players'),
        page('Compare players', '/players/compare', 'bball-compare'),
        { label: 'Recent form', tabs: [tab('Last games', '/leaders'), tab('Best five seasons', '/players/stretches', 'bball-best-stretches', NBA)] },
        page('Shot charts', '/shots', 'bball-league-shots'),
        page('Player table', '/players/table', 'bball-player-table', PROS, 'Pick your own columns'),
    ] },
    { label: 'Season', hubs: [
        page('Standings', '/standings', 'bball-playoff-picture', PROS),
        { label: 'Playoffs', tabs: [tab('Series', '/series', 'bball-series', PROS), tab('Top scorers', '/series/scorers', 'bball-playoff-scorers', NBA)] },
        { label: 'NBA Cup', tabs: [{ label: 'NBA Cup', path: '/cup', flags: ['bball-nba-cup'], leagues: NBA, cup: true }] },
        { label: 'Bracketology', tabs: [
            tab('Projected field', '/bracketology', 'bball-bracketology', COLLEGE), tab('Pick a bracket', '/bracketology/pick', ['bball-bracketology', 'bball-bracket-picker'], COLLEGE),
        ] },
        { label: 'Tournaments', tabs: [
            tab('This season', '/tournaments', 'bball-series', COLLEGE), tab('Early season', '/tournaments/early', 'bball-early-events', COLLEGE),
            tab('NCAA history', '/tournaments/ncaa', 'bball-ncaa-history', COLLEGE),
        ] },
        page('Preseason ratings', '/teams/preseason', 'bball-preseason', COLLEGE),
        page('WNBA draft', '/draft', 'bball-draft-board', ['wbb']),
        { label: 'NBA draft', tabs: [
            tab('Draft board', '/draft', 'bball-draft-board', ['mbb']), tab('Pros by college', '/pros', 'bball-college-pros', ['mbb']),
        ] },
        page('Prediction tracker', PREDICTIONS_PATH),
    ] },
    { label: 'Tools', hubs: [
        { label: 'Finders', tabs: [tab('Games', '/games/find', 'game-finder'), tab('Player seasons', '/search/seasons', 'bball-season-search')] },
        page('Scatter plot', '/scatter'),
        page('Trade builder', '/teams/trade', ['bball-trade-builder', 'bball-current-impact'], NBA),
        page('Mini games', '/play', 'bball-mini-games', PROS),
        GUIDES,
        ALL_PAGES,
    ] },
];

export interface MenuViewer {
    /** is a page's flag on in this viewer's menu */
    listed: (flag: string) => boolean;
    cupWindow: boolean;
    /** for a page no single flag opens */
    opens?: (path: string) => boolean;
}

/** The menu one league shows this viewer: the tabs whose flags are listed, the hubs left with one, the sections left with a hub. */
export function siteMenu(league: League, { listed, cupWindow, opens }: MenuViewer): SiteSection[] {
    const all = LEAGUES[league].sport === 'football' ? FOOTBALL : BASKETBALL;
    const open = (t: SiteTab) => (!t.leagues || t.leagues.includes(league)) && (t.flags ?? []).every(listed) && (!t.cup || cupWindow) && (!opens || opens(t.path));
    return all
        .map((s) => ({ ...s, hubs: s.hubs.map((h) => ({ ...h, tabs: h.tabs.filter(open).map((t) => ({ ...t, path: t.path.replaceAll('{year}', String(METRIC_YEAR)) })) })).filter((h) => h.tabs.length) }))
        .filter((s) => s.hubs.length);
}

/** A hub's second line: its pages, as this viewer has them, so it never promises one that is not there. */
export function hubNote(hub: SiteHub): string | undefined {
    if (hub.tabs.length < 2) return hub.note;
    const inside = hub.tabs.filter((t) => t.label !== hub.label);
    const names = inside.slice(0, 4).map((t, i) => (i && !/^(N[A-Z]|Next Gen)/.test(t.label) ? t.label[0].toLowerCase() + t.label.slice(1) : t.label));
    return names.join(', ') + (inside.length > 4 ? ' and more' : '');
}

/** One page whatever its season: /year/2019/teams/offensive is the Offense tab. A one-view board keeps the query that names it. */
export const pageKey = (path: string): string => path.replace(/^\/year\/\d+(?=\/)/, '/year').replace(/(.)\/$/, '$1');

/**
 * The hub this page is a tab of, and which. `path` is league-relative. A tab that names a view (`?board=teams&group=flow`)
 * is this page only while the query says the same; of two that fit, the one naming more wins. `defaults` is the view a page
 * opens on when its query names none (/leaderboards).
 */
export function currentTab(sections: readonly SiteSection[], path: string, query: URLSearchParams, defaults: Readonly<Record<string, string>> = {}): { hub: SiteHub; tab: SiteTab } | null {
    let best: { hub: SiteHub; tab: SiteTab; score: number } | null = null;
    for (const hub of sections.flatMap((s) => s.hubs)) for (const t of hub.tabs) {
        if (t.path.includes('#')) continue; // a place on another hub's page
        const [at, q = ''] = t.path.split('?');
        const named = [...new URLSearchParams(q)].filter(([k]) => k !== 'season');
        if (pageKey(at) !== pageKey(path) || !named.every(([k, v]) => (query.get(k) || defaults[k]) === v)) continue;
        if (!best || named.length > best.score) best = { hub, tab: t, score: named.length };
    }
    return best && { hub: best.hub, tab: best.tab };
}

/** Months (1 to 12) a scoreboard shortcut belongs to; none is all year. */
interface Shortcut { path: string; label: string; months?: readonly number[] }
const SHORTCUTS: Record<League, readonly Shortcut[]> = {
    cfb: [
        { label: 'Playoff', path: '/playoff', months: [11, 12, 1] }, { label: 'TV schedule', path: '/tv', months: [8, 9, 10, 11, 12, 1] },
        { label: 'Transfer portal', path: '/portal', months: [12, 1, 2, 3, 4, 5, 6, 7] }, { label: 'Rankings', path: '/rankings' }, { label: 'Standings', path: '/standings', months: [9, 10, 11, 12] },
        { label: 'Stay or go', path: '/stay-or-go', months: [12, 1] }, { label: 'NFL draft', path: '/draft', months: [2, 3, 4, 5] },
        { label: 'Team stats', path: '/year/{year}/teams/differential' }, { label: 'Player stats', path: '/year/{year}/players/passing' }, { label: 'Roster make-up', path: '/rosters', months: [5, 6, 7, 8] },
    ],
    nfl: [
        { label: 'Playoff picture', path: '/playoff-picture', months: [11, 12, 1] }, { label: 'TV schedule', path: '/tv', months: [9, 10, 11, 12, 1, 2] }, { label: 'Standings', path: '/standings' },
        { label: 'Team stats', path: '/year/{year}/teams/differential' }, { label: 'Player stats', path: '/year/{year}/players/passing' }, { label: 'Matchups', path: '/game/matchup' },
    ],
    nba: [
        { label: 'The Daily', path: '/daily' }, { label: 'Playoffs', path: '/series', months: [4, 5, 6] }, { label: 'NBA Cup', path: '/cup' },
        { label: 'Standings', path: '/standings' }, { label: 'Team stats', path: '/leaderboards?board=teams&group=ratings' }, { label: 'Player stats', path: '/leaderboards?board=impact' }, { label: 'Mini games', path: '/play' },
    ],
    wnba: [
        { label: 'The Daily', path: '/daily' }, { label: 'Playoffs', path: '/series', months: [9, 10] }, { label: 'Standings', path: '/standings' },
        { label: 'Team stats', path: '/leaderboards?board=teams&group=ratings' }, { label: 'Player stats', path: '/leaderboards?board=impact' }, { label: 'Mini games', path: '/play' },
    ],
    mbb: [], wbb: [],
};
const COLLEGE_SHORTCUTS: readonly Shortcut[] = [
    { label: 'Bracketology', path: '/bracketology', months: [12, 1, 2, 3, 4] }, { label: 'Tournaments', path: '/tournaments', months: [11, 12, 3, 4] }, { label: 'Conferences', path: '/conferences' },
    { label: 'Team stats', path: '/leaderboards?board=teams&group=ratings' }, { label: 'Player stats', path: '/players/ranks' }, { label: 'Best games', path: '/best-games' },
];
const MAX_SHORTCUTS = 6;

/** A tab whose own flag is one Plus sells: its page shows the Plus card without it (utils/plus.ts knows most by path, not these). */
export const isPlusTab = (t: SiteTab): boolean => (t.flags ?? []).some((f) => BBALL_PLUS_FLAGS.has(f));

/** The scoreboard's shortcut row: this month's pages, of the ones `sections` lists, then All pages. */
export function shortcuts(league: League, sections: readonly SiteSection[], month: number): SiteTab[] {
    const listed = new Set(sections.flatMap((s) => s.hubs).flatMap((h) => h.tabs).map((t) => t.path));
    const all = COLLEGE.includes(league) ? COLLEGE_SHORTCUTS : SHORTCUTS[league];
    return [
        ...all.filter((s) => !s.months || s.months.includes(month)).map(({ label, path }) => ({ label, path: path.replaceAll('{year}', String(METRIC_YEAR)) }))
            .filter((s) => listed.has(s.path)).slice(0, MAX_SHORTCUTS),
        { label: 'All pages', path: PAGES_PATH },
    ];
}
