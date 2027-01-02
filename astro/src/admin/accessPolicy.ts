import { isFeatureEnabled, isFlagLive, isPlusLaunched } from '../utils/features';
import {
    PRO_ADDONS, PRO_TIERS, isProTier, type ProAddon, type ProViewer,
    hasProPanels, isOpenProPath, isProPath, proAllows, proRequirement,
} from '../utils/pro';
import {
    isBasketballPath, isPlusGatedPage, isPlusPath, isPlusPlayerPath, isTeamLeadersPath, playerSectionLocked, plusTeamBoard, plusTeaserDefault, plusTeaserPage, teamBoardLive,
    PLUS_TEAM_BOARDS, PLUS_NFL_TEAM_BOARDS, PLUS_TEASER_ROWS, type PlusViewer,
} from '../utils/plus';
import { isNbaTeamCapPath } from '../utils/nbaCap';
import { METRIC_YEAR } from '../utils/constants';
import { NBA_PLAYER_2026 } from '../features/flags/evidence/shared';
import { isNcaaDashboards } from '../basketball/dashboards';
import { BASKETBALL_LEAGUES, type BasketballLeague } from '../utils/league';

export const audiences = ['guest', 'plus', ...PRO_TIERS] as const;
type Audience = typeof audiences[number];
export const surfaces = ['public', 'preview', 'launch'] as const;
type Surface = typeof surfaces[number];
export interface Selection { tier: Audience; surface: Surface; addons: ProAddon[] }

// Only these reviewed, fixed GET pages may be rendered. File/API examples are policy checks only.
// Never pass user-supplied paths, query strings, credentials or customer identifiers into a render.
interface Sample {
    name: string;
    path: string;
    flags: string[];
    matrixOnly?: boolean;
    basketballSection?: { league: BasketballLeague; kind: 'value' | 'outlook' };
}
const page = (name: string, path: string, ...flags: string[]): Sample => ({ name, path, flags });
const policy = (name: string, path: string, ...flags: string[]): Sample => ({ name, path, flags, matrixOnly: true });

// The NFL report probe checks the same captured game as the matrix.
export const nflSample = { season: 2026, game: '401873094', away: 29, home: 27 } as const;

// Match the rated player seasons in player-war.json.gz used by the plan catalog.
export const basketballPlayers = {
    nba: NBA_PLAYER_2026, wnba: '/wnba/players/1628932?season=2025',
    mbb: '/mbb/players/4848625?season=2026', wbb: '/wbb/players/5239100?season=2026',
};
const outlookTeams = { nba: '1610612738', wnba: '1611661328', mbb: '150', wbb: '41' };

export function outlookPath(league: BasketballLeague): string {
    const season = league === 'nba' ? 2027 : 2026;
    return '/' + league + '/team/' + outlookTeams[league] + '?season=' + season;
}

function sectionPages(league: BasketballLeague): Sample[] {
    return [
        { ...page('Player profile · WAR', basketballPlayers[league], league),
            basketballSection: { league, kind: 'value' } },
        { ...page('Projected wins and simulated odds', outlookPath(league), league),
            basketballSection: { league, kind: 'outlook' } },
    ];
}

export const samples: Sample[] = [
    page('College glossary', '/glossary/'),
    page('NFL glossary', '/nfl/glossary', 'nfl'),
    page('College scoreboard', '/'),
    page('NFL scoreboard', '/nfl', 'nfl'),
    page('College game', '/game/401729745'),
    page('College player (QB)', '/players/5164313?season=2025', 'player-pages'),
    page('College player (receiver)', '/players/5079720?season=2026', 'player-pages'),
    page('NFL player (receiver)', '/nfl/players/16800?season=2024', 'nfl', 'player-pages'),
    page('All-time receiving · TEPA', '/nfl/all-time/players/receiving?sort=TEPA', 'nfl', 'all-time-leaderboards'),
    page('NFL game', `/nfl/game/${nflSample.game}`, 'nfl'),
    page('Pricing', '/pricing'),
    page('Plus home', '/plus'),
    page('College fourth downs', '/plus/fourth-downs'),
    page('NFL fourth downs', '/plus/fourth-downs?league=nfl&season=2025', 'nfl', 'nfl-fourth-down'),
    page('College cumulative EPA', '/charts/team-epa?team=333&from=2025-08-01&to=2026-02-28', 'team-epa-timeline'),
    page('NFL cumulative EPA', '/nfl/charts/team-epa?team=12&from=2025-08-01&to=2026-02-28', 'nfl', 'team-epa-timeline'),
    policy('Saved teams API', '/plus/api/teams'),
    policy('Play export', '/plus/export/cfb/401729745/plays.csv'),
    policy('Season finder export', '/plus/export/cfb/player-seasons.csv?stat1=pass_yards&val1=4000', 'season-finder-v2'),
    policy('Team season finder export', '/plus/export/nfl/team-seasons.csv?from=2025', 'nfl', 'team-season-finder'),
    policy('Box score export', '/plus/export/nfl/401872922/box.csv', 'nfl'),
    ...['', '/nfl'].flatMap(prefix => {
        const flags = prefix ? ['nfl'] : [];
        return [
            page('Game finder', prefix + '/games/find', ...flags, 'game-finder'),
            page('Season search', prefix + '/search/seasons', ...flags, 'stat-search'),
            page('Team season finder', prefix + '/search/team-seasons', ...flags, 'team-season-finder'),
            page('All-time passing', prefix + '/all-time/players/passing', ...flags, 'all-time-leaderboards'),
            page('All-time teams', prefix + '/leaders/teams', ...flags, 'team-leaders'),
            page(prefix ? 'Franchises' : 'Programs', prefix + '/leaders/teams?view=programs', ...flags, 'team-leaders'),
            page('One-season teams', prefix + '/leaders/teams?season=2025', ...flags, 'team-leaders'),
            page('All-time special teams', prefix + '/leaders/special-teams', ...flags, 'special-teams-leaders'),
            page('One-season special teams', prefix + '/leaders/special-teams?season=2025', ...flags, 'special-teams-leaders'),
            page('All-time coach seasons', prefix + '/coaches/efficiency?view=seasons', ...flags, 'coaches', 'coach-all-time'),
            page('Coach careers', prefix + '/coaches/efficiency', ...flags, 'coaches'),
            page("This season's coaches", prefix + '/year/' + METRIC_YEAR + '/coaches/efficiency', ...flags, 'coaches'),
            page('Coaches of a past season', prefix + '/year/2025/coaches/efficiency', ...flags, 'coaches'),
            page('Usage', prefix + '/year/2026/players/usage', ...flags, 'usage-leaderboard'),
            page('Form', prefix + '/year/' + METRIC_YEAR + '/form', ...flags, 'form'),
            page('Form · most improved', prefix + '/year/' + METRIC_YEAR + '/form?view=improved', ...flags, 'form'),
            page('Player chart', prefix + '/charts/builder?entity=player&category=passing', ...flags, 'chart-builder-v2', 'chart-builder-players'),
            ...(prefix ? PLUS_NFL_TEAM_BOARDS : PLUS_TEAM_BOARDS).map(slug =>
                page('Team board', prefix + '/year/2025/teams/' + slug, ...flags)),
        ];
    }),
    page('Rankings movement', '/rankings?view=movement&poll=ap&season=2026', 'rankings-analytics'),
    page('NFL rankings', '/nfl/rankings', 'nfl', 'rankings-analytics'),
    page('Next Gen Stats season', '/nfl/year/2025/ngs/passing', 'nfl', 'nfl-ngs'),
    page('Next Gen Stats week', '/nfl/year/2025/ngs/passing?week=1', 'nfl', 'nfl-ngs'),
    page("Men's college conferences", '/mbb/conferences', 'mbb', 'bball-conferences'),
    page("Women's college conferences", '/wbb/conferences', 'wbb', 'bball-conferences'),
    page('NBA game', '/nba/game/401909088', 'nba'),
    page('Nets cap sheet', '/nba/team/1610612751/cap', 'nba', 'nba-team-cap-sheet'),
    ...BASKETBALL_LEAGUES.flatMap(lg => [
        ...sectionPages(lg),
        page('Game finder', '/' + lg + '/games/find', lg, 'game-finder'),
        page('Season search', '/' + lg + '/search/seasons', lg, 'bball-season-search'),
        page('Career points', '/' + lg + '/all-time/players/pts', lg, 'bball-all-time'),
        page('League shots', '/' + lg + '/shots', lg, 'bball-league-shots'),
        ...['value', 'poe', 'lineups', 'impact'].map(board =>
            page(board === 'value' ? 'WAR leaderboard' : 'Leaderboard', '/' + lg + '/leaderboards?board=' + board, lg, 'bball-leaderboards-v2',
                ...(['value', 'poe'].includes(board) ? ['bball-war-boards'] : []))),
    ]),
    page('Pro home', '/pro'),
    page('Methodology', '/pro/methodology'),
    page('Player comparison', '/pro/compare'),
    page('Teams', '/pro/teams'),
    page('Rosters', '/pro/rosters'),
    page('Position groups', '/pro/positions'),
    page('Market', '/pro/market'),
    page('Role reports', '/pro/roles'),
    page('Odds', '/pro/odds', 'pro-odds'),
    page('Men\'s college basketball home', '/pro/mbb', 'pro-mbb'),
    page('Men\'s college basketball rosters', '/pro/mbb/rosters', 'pro-mbb'),
    // 2027 MBB WAR pairs Flory Bidunga (5044426) with team 97. Keep saved boards and files policy-only.
    page('Men\'s college basketball player profile', '/pro/mbb/players/5044426', 'pro-mbb'),
    page('Men\'s college basketball roster report', '/pro/mbb/rosters/97', 'pro-mbb'),
    page('Men\'s college basketball staff workspace', '/pro/mbb/staff', 'pro-mbb-staff'),
    page('Women\'s college basketball staff workspace', '/pro/wbb/staff', 'pro-wbb-staff'),
    policy('Men\'s college basketball roster PDF', '/pro/file/pro/mbb/2027/rosters/97.pdf', 'pro-mbb'),
    policy('Men\'s college basketball portal board', '/pro/mbb/portal', 'pro-mbb'),
    policy('Men\'s college basketball portal classes', '/pro/mbb/classes', 'pro-mbb', 'pro-mbb-portal-views'),
    policy('College basketball transfer impact', '/pro/mbb/impact', 'pro-mbb'),
    policy('College basketball team transfer impact', '/pro/mbb/impact/97', 'pro-mbb'),
    policy('Men\'s college basketball roster outlook', '/pro/mbb/builder', 'pro-mbb'),
    policy('Men\'s college basketball roster builder', '/pro/mbb/builder/97', 'pro-mbb'),
    policy('Men\'s college basketball transfer fit search', '/pro/mbb/fit', 'pro-mbb'),
    policy('Men\'s college basketball transfer fit report', '/pro/mbb/fit/5044426', 'pro-mbb'),
    policy('Men\'s college basketball board CSV', '/pro/file/pro/mbb/2027/portal/board.csv', 'pro-mbb'),
    policy('Men\'s college basketball profile PDF', '/pro/file/pro/mbb/2027/players/5044426.pdf', 'pro-mbb'),
    policy('Portal board', '/pro/portal'),
    policy('Portal match', '/pro/portal/match', 'pro-portal-match'),
    policy('Football transfer fit search', '/pro/fit', 'pro-football-fit'),
    policy('Football transfer fit report', '/pro/fit/4433971', 'pro-football-fit'),
    policy('Roster budget', '/pro/budget', 'pro-budget'),
    policy('Play Finder', '/pro/plays', 'play-finder'),
    policy('Saved board', '/pro/board'),
    policy('Player export', '/pro/export'),
    policy('Program report', '/pro/roles/team/333'),
    policy('Collective report', '/pro/roles/collective/333'),
    policy('Athletic director report', '/pro/roles/ad/333'),
    policy('Agent report', '/pro/roles/agent/market'),
    policy('Player report', '/pro/roles/player/4433971'),
    policy('PFF download', '/pro/file/pro/2025/players/4433971.pff.pdf'),
    policy('Coach dossier', '/pro/file/pro/coaches/report.pdf'),
];

export function selection(query: URLSearchParams): Selection | undefined {
    const tier = audiences.find(t => t === (query.get('tier') ?? 'guest'));
    const surface = surfaces.find(s => s === (query.get('surface') ?? 'preview'));
    if (!tier || !surface) return;
    return { tier, surface, addons: PRO_ADDONS.filter(a => query.getAll('addon').includes(a)) };
}

// Explain the same requirement the live route enforced. Do not infer
// missing add-ons from a denial on a tier-only route.
function restriction(path: string) {
    const need = proRequirement(path);
    if (need?.tiers) {
        if (!need.tiers.length) return 'No eligible tier';
        const names = need.tiers.map(tier => tier[0].toUpperCase() + tier.slice(1));
        return names.join(' or ') + ' required';
    }
    if (need?.addon) return 'Professional plan with ' + need.addon + ' add-on required';
    return 'Professional plan required';
}

export type Access = 'Open' | 'Teaser' | 'Plus' | 'Restricted' | 'Off';
export function inspect(sample: Sample, { tier, surface, addons }: Selection) {
    const url = new URL(sample.path, 'https://gameonpaper.com');
    const { pathname: path, searchParams: query } = url;
    const flags = { preview: surface !== 'public', flagOverrides: surface === 'launch' ? { 'gop-plus': true } : undefined };
    const live = (flag: string) => isFlagLive(flag, flags);
    const identity = { email: 'viewer@example.invalid', expires: '2099-01-01' };
    const plus: PlusViewer | null = tier === 'guest' ? null : { ...identity, tier };
    const pro: ProViewer | null = isProTier(tier) ? { ...identity, tier, addons } : null;
    const locals: Partial<App.Locals> = { ...flags, adminAuthed: false, adminPlus: false, plus: null, pro: null };
    const result = (access: Access, reason: string) => ({ access, reason, locals });
    const missing = sample.flags.find(f => !live(f));
    if (missing) return result('Off', missing);
    const board = plusTeamBoard(path);
    if (board && !teamBoardLive(board.slug, board.year, live, board.league)) return result('Off', 'Team board unavailable');
    const plusOn = isFeatureEnabled('gop-plus', flags);
    if (path === '/pricing' && !live('pro') && !plusOn) return result('Off', 'Pricing unavailable');
    if (isProPath(path)) {
        if (!live('pro')) return result('Off', 'pro');
        if (!isOpenProPath(path) && (!pro || !proAllows(pro, path))) return result('Restricted', restriction(path));
        locals.pro = pro;
    }
    if (isPlusPath(path) && !plusOn) return result('Off', 'gop-plus');
    const gated = plusOn && isPlusGatedPage(path, flags, query);
    if (gated || isPlusPath(path)) {
        if (!plus) {
            if (!gated || !plusTeaserPage(path, flags, query)) return result('Plus', 'Plus required');
            const home = plusTeaserDefault(path, query);
            if (home) return result('Plus', 'Guests redirect to ' + home);
            locals.plusTeaser = true;
            return result('Teaser', sample.flags.includes('form')
                ? 'Default view only, up to ' + PLUS_TEASER_ROWS + ' rows' : 'Limited rows');
        }
        locals.plus = plus;
    }
    if (isNbaTeamCapPath(path) && !plus) return result('Teaser', 'Subscription required for cap data');
    if (isNbaTeamCapPath(path) || (plusOn && isTeamLeadersPath(path, live)) || (isPlusLaunched(flags) && (isBasketballPath(path) || isPlusPlayerPath(path, live)))) locals.plus = plus;
    if (/^\/nfl\/players\/\d+$/.test(path)) {
        if (!live('nfl-player-war')) return result('Open', 'NFL WAR disabled');
        return result('Open', playerSectionLocked(locals) ? 'NFL WAR requires Plus' : 'NFL WAR included when populated');
    }
    // Value gates one section. Readers still get the free player page.
    if (/^\/players\/\d+$/.test(path)) {
        if (!live('cfb-player-war')) return result('Open', 'College WAR disabled');
        return result('Open', playerSectionLocked(locals) ? 'College WAR requires Plus' : 'College WAR included when populated');
    }
    // A team or player page can be open while one of its sections is gated.
    const section = sample.basketballSection;
    if (section?.kind === 'value') {
        if (!live('bball-war')) return result('Open', 'Player WAR disabled');
        return result('Open', isFeatureEnabled('bball-war', locals)
            ? 'Player WAR included when populated' : 'Player WAR requires Plus');
    }
    if (section?.kind === 'outlook') {
        if (!live('bball-odds-history')) return result('Open', 'Season projections disabled');
        if (isNcaaDashboards(section.league)) {
            if (!live('bball-bracketology-odds')) return result('Open', 'Projected wins included, simulated odds disabled');
            if (!isFeatureEnabled('bball-bracketology-odds', locals))
                return result('Open', 'Projected wins included, simulated odds require Plus');
        }
        return result('Open', 'Projected wins and simulated odds included when populated');
    }
    if (hasProPanels(path, live)) {
        locals.pro = pro && proAllows(pro, '/pro/odds') ? pro : null;
        return result('Open', locals.pro ? 'Pro panels included when populated' : 'Without Pro panels');
    }
    return result('Open', 'Route allowed');
}
