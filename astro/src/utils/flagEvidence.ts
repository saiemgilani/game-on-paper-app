// The evidence manifest for every 'preview' flag in features.ts: what each one reads, where it renders, and what
// stands between it and 'on'. The nightly evidence job turns each entry into a card (Data API support, a live check
// at phone and desktop width, Lighthouse, tests, screenshots, PRs, gates); test/flagEvidence.test.ts keeps the
// manifest in step with FLAGS. An entry leaves when its flag goes 'on'.
//
// Every fact here is read from the code (the flag's comment in features.ts and the resources/routes it reads
// through). A data source the code does not name is UNKNOWN, with a `todo`, so the Data API check fails it visibly
// rather than passing on a guess.

import { BASKETBALL } from '../basketball/config';
import { shotsTable } from '../basketball/dashboards';
import { LEAGUES, type BasketballLeague, type League } from './league';

/** A read the code does not make plain yet: the Data API check fails an entry that carries it. */
export const UNKNOWN = 'unknown';

export interface FlagEvidence {
    /** the surfaces it renders on; 'site' for a page outside any league */
    leagues: (League | 'site')[];
    /** up to 4 sample pages with a real season, team, player or game; each is loaded at 390 px and at 1280 px */
    routes: string[];
    /**
     * Data API reads as '<schema>/<table>' (GET https://data.sportsdataverse.org/v1/<schema>/<table>), only the
     * reads this flag adds; [] when it adds none (see `sources`); [UNKNOWN] when the code does not say.
     * An endpoint that takes its own query and refuses `order=-season` (game_finder) is '<schema>/<table>?<query>':
     * the evidence job sends that query with `limit=1`, newest first, and grades the first row's season. `{season}` in
     * the query is the season the schema should hold on the day of the run. A table too large to sort unbounded (pbp)
     * is read as `?season={season}` instead: one season's rows, any of them.
     */
    reads: string[];
    /** inputs that are not Data API tables: the processor, ESPN, static files, KV, R2 */
    sources?: string[];
    /** sportsdataverse-data release tags the reads depend on, where the code names one */
    releases?: string[];
    /** named reviews outside the automated checks; the card shows each as cleared or not */
    gates?: string[];
    /**
     * other flags that must also be on for this one to show on its sample routes, beyond the league namespace flags
     * (nba, wnba, mbb, wbb) that every basketball entry needs for its leagues
     */
    requires?: string[];
    /** the rendered root the live check looks for; default [data-flag="<flag>"]; null when no preview viewer can see one */
    selector?: string | null;
    /** the PR that added the flag */
    prs: number[];
    /** PRs that carry evidence for it (screenshots, checks, draft promotions) */
    evidence?: number[];
    /** what is missing from this entry or must happen before promotion */
    todo?: string;
}

const BB: BasketballLeague[] = ['nba', 'wnba', 'mbb', 'wbb'];
const PRO: BasketballLeague[] = ['nba', 'wnba'];
const COLLEGE: BasketballLeague[] = ['mbb', 'wbb'];

/** reads from a league's stats source (leagueSource: nba_stats, wnba_stats, mbb, wbb) */
const stats = (tables: string[], leagues: BasketballLeague[] = BB) =>
    leagues.flatMap((l) => tables.map((t) => `${LEAGUES[l].sdvSchema}/${t}`));
/** reads from a league's ESPN-keyed games source (BASKETBALL[league].gamesSource: nba, wnba, mbb, wbb) */
const games = (tables: string[], leagues: BasketballLeague[] = BB) =>
    leagues.flatMap((l) => tables.map((t) => `${BASKETBALL[l].gamesSource.schema}/${t}`));

/**
 * game_finder's probe, what the page asks by default (utils/gameFinder.ts finderQuery): player rows in the current
 * season, newest game first. The endpoint answers 400 to `order=-season`, and times out without a season range.
 */
const FINDER_PROBE = 'unit=player&season_from={season}&season_to={season}&order=-game_date';

/**
 * The play-by-play probe, bounded to a season. Unbounded (`order=-season`), it sorts the whole table: on mbb.pbp that took
 * 30 s and answered 503 (2026-12-05), where `season=2027` answered in 0.2 s. The pages themselves read pbp by game id.
 */
const PBP_PROBE = 'pbp?season={season}';

/** what a league namespace's own pages read: the landing and teams index, a team or player dashboard, a final */
const namespace = (l: BasketballLeague) => [...new Set([
    ...games(['schedule', PBP_PROBE, 'team_box', 'player_box', 'play_wp', 'game_team_rates', 'game_player_rates'], [l]),
    ...stats([shotsTable(l), 'shot_player_games', 'shot_season_players', 'shot_team_context', 'shot_league_context'], [l]),
    ...(COLLEGE.includes(l) ? stats(['schedule', 'shot_coverage', 'team_group_seasons', 'group_seasons'], [l]) : []),
])];

// sample pages: ids from merged PRs' evidence and committed walkthroughs, the game ids checked against ESPN on 2026-12-03
// (finals unless named otherwise; *_PREGAME are scheduled for 2027 and stay pregame until then)
const NBA_TEAM = '/nba/team/1610612751?season=2027';
const MBB_TEAM = '/mbb/team/150?season=2027';
const WNBA_TEAM = '/wnba/team/1611661328?season=2026';
const WBB_TEAM = '/wbb/team/2579?season=2027';
const NBA_PLAYER = '/nba/players/1629029?season=2027';
const NBA_PLAYER_2026 = '/nba/players/1629008?season=2026';
const WNBA_PLAYER = '/wnba/players/1628932?season=2026';
const NBA_FINAL = '/nba/game/401909088';
const NBA_FINAL_2 = '/nba/game/401909834';
const MBB_FINAL = '/mbb/game/401920536';
const NBA_PREGAME = '/nba/game/401910696'; // 2027-03-10
const MBB_PREGAME = '/mbb/game/401926127'; // 2027-02-13
const CFB_FINAL = '/game/401856682';

const BASKETBALL_SIGNOFF = 'design-owner-signoff';

/** ACC-2026-0374, 0383 and 0389: the college scatter's medians and logos, and the leaderboards' conference select */
const CBB_INBOX_PR = 850;

/** the batch of #gop-inbox asks (G22-G26) */
const GOP_INBOX_PR = 769;

export const FLAG_EVIDENCE: Record<string, FlagEvidence> = {
    // ---- the four basketball leagues (namespaces gated in middleware) ----
    'nba': {
        // the root (data-flag={league}) is on the landing and the teams index; team, player and game pages read through it
        leagues: ['nba'], routes: ['/nba', '/nba/teams'], reads: namespace('nba'),
        sources: ['processor: GET /nba/<id>/process (games not in the Data API)'],
        gates: [BASKETBALL_SIGNOFF], prs: [312], evidence: [595, 597],
    },
    'wnba': {
        // the player page and the board's Season vs Current view carry 'wnba-current-impact' ('on' since NM-0434)
        leagues: ['wnba'], routes: ['/wnba', '/wnba/teams', WNBA_PLAYER, '/wnba/leaderboards?season=2026&impact=current'], reads: namespace('wnba'),
        sources: ['processor: GET /wnba/<id>/process'],
        gates: [BASKETBALL_SIGNOFF], prs: [332], evidence: [595],
    },
    'mbb': {
        leagues: ['mbb'], routes: ['/mbb', '/mbb/teams'], reads: namespace('mbb'),
        sources: ['processor: GET /mbb/<id>/process'],
        gates: [BASKETBALL_SIGNOFF], prs: [341], evidence: [595],
    },
    'wbb': {
        leagues: ['wbb'], routes: ['/wbb', '/wbb/teams'], reads: namespace('wbb'),
        sources: ['processor: GET /wbb/<id>/process'],
        gates: [BASKETBALL_SIGNOFF], prs: [343], evidence: [595],
    },

    // ---- basketball hub ----
    'bball-hub': {
        leagues: BB, routes: ['/nba', '/wnba', '/mbb', '/wbb'], reads: games(['schedule', 'game_lines']),
        prs: [458],
        todo: 'on promotion the NBA landing moves to /nba/roster: purge its cached 404 and the cached /nba landing (the flag comment)',
    },
    'bball-hub-tonight': {
        leagues: BB, routes: ['/nba', '/mbb'], reads: games(['player_box', 'play_wp']), requires: ['bball-hub'], prs: [460],
    },
    'bball-hub-dashboards': {
        leagues: BB, routes: ['/nba?follow=25', '/mbb?follow=150'],
        reads: [...stats(['player_war', 'team_strength']), ...stats(['season_standings'], PRO), ...games(['schedule'])],
        requires: ['bball-hub'], prs: [461],
    },

    // ---- basketball season boards (own routes) ----
    'bball-best-games': {
        leagues: BB, routes: ['/nba/best-games', '/mbb/best-games'], reads: games(['game_excitement', 'schedule']), prs: [470], evidence: [596],
    },
    'bball-bracketology': {
        leagues: COLLEGE, routes: ['/mbb/bracketology', '/wbb/bracketology'],
        reads: stats(['season_sims', 'bracketology', 'team_resume'], COLLEGE), prs: [470], evidence: [596],
    },
    'bball-bracketology-odds': {
        leagues: COLLEGE, routes: ['/mbb/bracketology', '/wbb/bracketology'],
        reads: stats(['season_sims'], COLLEGE), requires: ['bball-bracketology'], prs: [810],
        todo: 'the round columns fill from the first daily snapshot after the sdv-db deploy and are null from the First Four on; the section hides while they are null',
    },
    'bball-playoff-picture': {
        leagues: PRO, routes: ['/nba/standings', '/wnba/standings'],
        reads: stats(['season_sims', 'season_standings', 'lottery_odds'], PRO), prs: [470], evidence: [596],
    },
    'bball-nba-cup': {
        leagues: ['nba'], routes: ['/nba/cup', '/nba/cup?view=odds', '/nba/standings'],
        reads: stats(['cup_standings', 'cup_sims'], ['nba']), prs: [470], evidence: [597],
        todo: 'time-boxed: the Cup runs through December',
    },
    'bball-leaderboards-v2': {
        leagues: BB, routes: ['/nba/leaderboards?season=2027', '/mbb/leaderboards?season=2027'],
        reads: [...games(['player_impact'], PRO), ...games(['current_impact'], ['nba']), ...stats(['ncaa_rapm'], COLLEGE),
            ...stats(['team_season_rates', 'team_strength', 'team_season_flow', 'lineup_seasons']), ...stats(['shot_season_players'], PRO)],
        prs: [470],
    },
    'bball-war-boards': {
        leagues: BB, routes: ['/nba/leaderboards?season=2027&board=value', '/mbb/leaderboards?season=2027&board=poe'],
        reads: stats(['player_war', 'shot_quality_season', 'shot_season_players']), requires: ['bball-leaderboards-v2'], prs: [470],
    },
    // ACC-2026-0389: the Teams board is free; the Impact board (Plus once 'gop-plus' launches) adds the crosswalk read
    'bball-leaderboards-conference': {
        leagues: COLLEGE, routes: ['/mbb/leaderboards?season=2026&board=teams&conference=sec', '/wbb/leaderboards?season=2026&board=teams&conference=sec', '/mbb/leaderboards?season=2026&conference=sec'],
        reads: stats(['team_group_seasons', 'group_seasons', 'ncaa_player_crosswalk'], COLLEGE), requires: ['bball-leaderboards-v2'], prs: [CBB_INBOX_PR],
    },
    'bball-metric-help': {
        leagues: BB, // qualified=all: early in a season no NBA player has the 2,000 offensive possessions the default board asks for
        // (1,616 at most on 2026-12-05), and a board with no rows shows no help buttons
        routes: ['/mbb/leaderboards?season=2026', '/nba/leaderboards?season=2027&qualified=all'], reads: [],
        sources: ['static: glossary.json'], requires: ['bball-leaderboards-v2'], prs: [605],
    },
    // ACC-2026-0390: the basketball leagues' copies of the pages the site shares (utils/sitePages.ts)
    'bball-site-pages': {
        leagues: BB, routes: ['/nba/glossary', '/wnba/data-sources', '/mbb/changelog', '/wbb/data-sources'], reads: [],
        sources: ['static: glossary.json', 'static: pages/changelog/*.md'],
        // the pages are the site's; what only the flag renders is the Header's Tools link to the league's copy
        selector: 'a.dropdown-item[href$="/changelog"]:not([href="/changelog"])', prs: [853],
    },
    'nfl-site-pricing': {
        leagues: ['nfl'], routes: ['/nfl/pricing'], reads: [], sources: ['static: utils/plus.ts, utils/pro.ts'], requires: ['gop-plus'],
        // off, the route is the 404; on, it renders the pricing page's Plus card
        selector: '#plus', prs: [853],
    },
    'bball-impact-scatter': {
        leagues: PRO, routes: ['/nba/scatter?season=2027', '/nba/scatter?season=2027&view=teams', '/wnba/scatter'],
        reads: [...games(['player_impact'], PRO), ...stats(['team_strength'], PRO)], prs: [470], evidence: [596],
    },
    // ACC-2026-0366: 2025-26, the latest college season with ncaa_rapm rows (2026-27 has none yet, and says so)
    'bball-college-impact-scatter': {
        leagues: COLLEGE, routes: ['/mbb/scatter?season=2026', '/mbb/scatter?season=2026&view=teams', '/wbb/scatter?season=2026'],
        reads: stats(['ncaa_player_crosswalk', 'ncaa_rapm', 'team_strength'], COLLEGE), prs: [809],
    },
    // ACC-2026-0374 / 0383: the college team view of one conference (2025-26: team_strength's latest full college season)
    'bball-scatter-conference-medians': {
        leagues: COLLEGE, routes: ['/mbb/scatter?season=2026&view=teams&conference=sec&medians=di', '/wbb/scatter?season=2026&view=teams&conference=sec'],
        reads: [], sources: ['the scatter team view\'s own reads (team_strength, team_group_seasons, group_seasons)'],
        requires: ['bball-college-impact-scatter'], prs: [CBB_INBOX_PR],
    },
    'bball-scatter-full-logos': {
        leagues: COLLEGE, routes: ['/mbb/scatter?season=2026&view=teams&conference=sec', '/wbb/scatter?season=2026&view=teams&conference=sec'],
        reads: [], sources: ['the scatter team view\'s own reads', 'ESPN team logos (a.espncdn.com combiner)'],
        requires: ['bball-college-impact-scatter'], prs: [CBB_INBOX_PR],
    },
    'bball-league-shots': {
        leagues: BB, routes: ['/nba/shots', '/mbb/shots'], reads: stats(['shot_league_context', 'shot_team_context']), prs: [470], evidence: [596],
    },
    'bball-rolling-movers': {
        leagues: BB, routes: ['/nba/leaders', '/wnba/leaders', '/mbb/leaders'], reads: [],
        sources: ['the leaders page\'s own shot reads (no read of its own)'], prs: [470], evidence: [596],
    },
    'bball-coaches': {
        leagues: PRO, routes: ['/nba/coaches', '/wnba/coaches?season=2025'],
        reads: stats(['coach_careers', 'coach_seasons'], PRO), prs: [470], evidence: [596],
    },
    // NM-0408: 2024-25, a finished college season
    'bball-college-coaches': {
        leagues: COLLEGE, routes: ['/mbb/coaches', '/mbb/coaches?season=2025', '/wbb/coaches?season=2025&board=four-factors'],
        reads: stats(['coach_careers', 'coach_seasons'], COLLEGE), prs: [826],
    },
    'bball-series': {
        leagues: BB, routes: ['/nba/series?season=2025', '/nba/series/2025-11-25', '/mbb/tournaments?season=2025'],
        reads: [...games(['playoff_series_games', 'playoff_series_teams', 'playoff_series_players'], PRO),
            ...games(['tournament_run_games', 'tournament_run_teams', 'tournament_run_players'], COLLEGE)],
        prs: [506], evidence: [596],
    },
    // every league's finder ('bball-game-finder' until ACC-2026-0355); a Plus page while 'gop-plus' is on, so on /preview the
    // job lands on the Plus card unless it holds an entitlement (scripts/lib/flag-evidence-checks.mjs entitlementGated)
    'game-finder': {
        leagues: ['cfb', 'nfl', ...BB], routes: ['/games/find', '/nfl/games/find', '/nba/games/find', '/mbb/games/find'],
        reads: [...(['cfb', 'nfl'] as const).map((l) => `${LEAGUES[l].sdvSchema}/game_finder`), ...games(['game_finder'])].map((r) => `${r}?${FINDER_PROBE}`),
        prs: [507, 746], evidence: [746],
    },
    'bball-team-compare': {
        leagues: BB, routes: ['/nba/teams/compare?ids=1610612751,1610612738&season=2027', '/mbb/teams/compare?ids=150,153&season=2027'],
        reads: stats(['team_season_rates', 'team_strength']), prs: [501], evidence: [596],
    },
    'bball-compare': {
        leagues: BB, routes: ['/nba/players/compare?ids=1629008,1641730&season=2026', NBA_PLAYER],
        // ACC-2026-0380's position read: the pros' rosters, college's player_box (resources/nbaShots.ts retrievePlayerPosition)
        reads: [...stats(['rosters'], ['nba', 'wnba']), ...stats(['player_box'], ['mbb', 'wbb'])],
        sources: ['the player page\'s reads (bball-impact, bball-war, shooting)'], prs: [470], evidence: [596],
    },

    // ---- basketball team page sections ----
    'bball-team-season': {
        leagues: BB, routes: [NBA_TEAM, MBB_TEAM, WNBA_TEAM],
        reads: [...stats(['team_season_rates', 'team_strength']), ...games(['schedule', 'game_team_rates'])], prs: [470], evidence: [596],
    },
    'bball-team-strength': {
        leagues: BB, routes: [NBA_TEAM, MBB_TEAM], reads: stats(['team_strength']), requires: ['bball-team-season'], prs: [470], evidence: [596],
    },
    'bball-game-set': {
        leagues: BB, routes: ['/nba/team/1610612751?season=2027&games=last5', '/mbb/team/150?season=2027&games=conference', '/nba/players/1629008?season=2026&games=last5'],
        reads: [...stats(['team_game_possessions']), ...games(['schedule_crosswalk'], PRO), ...stats(['ncaa_team_box'], COLLEGE), ...games(['schedule'], COLLEGE)],
        requires: ['bball-team-season'], prs: [470], evidence: [596],
        todo: 'bball-team-season is needed on the team pages only; the player page shows it alone',
    },
    'bball-game-logs': {
        leagues: BB, routes: [NBA_TEAM, '/nba/players/1642962?season=2026', MBB_TEAM],
        reads: [...stats(['shot_quality_game', 'game_player_impact', 'epv_player_games', 'game_flow']), ...stats(['player_box'], PRO),
            ...stats(['ncaa_player_crosswalk', 'ncaa_player_box'], COLLEGE),
            ...games(['player_box', 'game_player_rates']), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO)],
        requires: ['bball-team-season'], prs: [470], evidence: [596],
        todo: 'bball-team-season is needed on the team pages only; the player page shows it alone',
    },
    'bball-schedule-context': {
        leagues: BB, routes: [NBA_TEAM, MBB_TEAM],
        reads: [...stats(['team_strength']), ...games(['game_lines', 'player_box', 'rated_priors'])],
        requires: ['bball-team-season'], prs: [470], evidence: [596],
    },
    'bball-team-trend': {
        leagues: BB, routes: ['/nba/team/1610612738?season=2027#trend', '/mbb/team/150?season=2027#trend', '/mbb/team/150?season=2027&trend=d1#trend'],
        reads: stats(['team_luck']), requires: ['bball-team-season'], prs: [525], evidence: [596],
        todo: "the board needs bball-team-season only; its five-game split (#five-split) also needs bball-schedule-context",
    },
    'bball-factor-points': {
        leagues: BB, routes: [NBA_TEAM, '/nba/team/1610612750?season=2026&basis=points#lineups'],
        reads: stats(['team_season_rates', 'lineup_seasons']), requires: ['bball-team-season', 'bball-lineups'], prs: [500], evidence: [596],
    },
    'bball-lineups': {
        leagues: BB, routes: ['/nba/team/1610612750?season=2027#lineups', '/mbb/team/150?season=2027&unit=2&basis=zones'],
        reads: [...stats(['lineup_seasons']), ...stats(['ncaa_player_box', 'ncaa_player_crosswalk'], COLLEGE)], prs: [470], evidence: [596],
    },
    'bball-on-off': {
        leagues: BB, routes: ['/nba/team/1610612750?season=2027', MBB_TEAM], // player_bio names a pro with no season row (routes/basketball/team.ts); college never reads it
        reads: [...stats(['player_on_off', 'player_wowy']), ...stats(['player_bio'], PRO)], prs: [470], evidence: [596],
    },
    'bball-lineup-shotchart': {
        leagues: BB, routes: ['/nba/team/1610612751?season=2027&p=1629008&s=on', '/wbb/team/36?season=2027', MBB_TEAM],
        reads: [...stats(['shot_lineups']), ...stats(['ncaa_player_crosswalk'], COLLEGE)], prs: [465], evidence: [596],
    },
    'bball-rank-neighbors': {
        leagues: BB, routes: [NBA_TEAM, MBB_TEAM], reads: stats(['team_strength']), prs: [470], evidence: [596],
    },
    'bball-depth-ladder': {
        leagues: BB, // 2026: the 2027 WAR run covered 90 teams on 2026-12-05, not Duke, and the ladder hides with no tiers
        routes: [NBA_TEAM, '/mbb/team/150?season=2026&tiers=d1'], reads: stats(['roster_tiers', 'roster_tier_shape']), prs: [505], evidence: [596],
    },
    'bball-two-for-one': {
        leagues: PRO, routes: ['/nba/team/1610612751?season=2026#two-for-one', '/nba/game/401810492#plays'], // the game: four marked plays
        reads: [...stats(['possessions'], PRO), ...games(['schedule_crosswalk'], PRO)], gates: ['owner-decision'], prs: [868],
        todo: 'set prs to the PR number once it opens; the WNBA shows nothing until sdv-db reloads wnba_stats.possessions with the 2-for-1 columns: then add /wnba/team/1611661328?season=2026 and /wnba/game/401856929',
    },
    'bball-shot-profile': {
        leagues: BB, routes: [NBA_TEAM, NBA_PLAYER, MBB_TEAM],
        reads: [...stats(['player_shot_zones', 'team_shot_zones', 'team_season_stats']), ...stats(['player_season_stats'], PRO),
            ...games(['player_season_stats'], COLLEGE), ...stats(['ncaa_player_crosswalk'], COLLEGE)],
        prs: [470], evidence: [596],
    },
    'bball-play-styles': {
        leagues: ['nba', 'mbb', 'wbb'], routes: [NBA_TEAM, NBA_PLAYER],
        reads: [...stats(['player_play_styles'], ['nba', 'mbb', 'wbb']), ...stats(['team_play_styles'], ['nba'])], prs: [470], evidence: [596],
    },
    // NM-0406: Arike Ogunbowale's 2025 row; the chips' root is BB-G17's (PlayStyleChips.astro), so the check finds it by id
    'wnba-play-styles': {
        leagues: ['wnba'], routes: ['/wnba/players/1629481?season=2025'],
        reads: games(['player_play_styles'], ['wnba']), requires: ['bball-play-styles'], selector: '#play-styles', prs: [829],
        todo: 'the sdv-db WNBA play-styles backfill (2006-2026) must run before the route shows a chip; on promotion, add wnba to '
            + "the glossary's Play style entry (glossary-basketball.json: its leagues and its last sentence)",
    },
    // ACC-0375: the Nets' cap sheet; no Data API read, the private release asset only (resources/nbaCap.ts)
    'nba-team-cap-sheet': {
        leagues: ['nba'], routes: ['/nba/team/1610612751/cap'], reads: [],
        sources: ['GitHub release sportsdataverse/nba-cap-data nba_cap_sheets: gop_team_cap.json (private, read with NBA_CAP_DATA_TOKEN)'],
        prs: [831],
        todo: 'set the NBA_CAP_DATA_TOKEN Worker secret (a read-only fine-grained token on sportsdataverse/nba-cap-data) before the '
            + 'route renders; the sheet itself needs a Plus or admin viewer (owner D5), so the evidence check sees the Plus card otherwise',
    },
    'bball-poe': {
        leagues: BB, routes: [NBA_TEAM, NBA_PLAYER, '/nba/game/401811022'], reads: stats(['shot_quality_game', 'shot_quality_season']), prs: [470], evidence: [596],
    },
    'bball-situational': {
        leagues: BB, routes: ['/nba/team/1610612750?season=2027', '/nba/players/1630162?season=2027', '/nba/game/401809773'],
        reads: [...stats(['situational_team', 'situational_player', 'situational_lineup', 'situational_team_games']),
            ...stats(['ncaa_team_box', 'ncaa_player_crosswalk'], COLLEGE), ...games(['schedule_crosswalk'], PRO)],
        prs: [470], evidence: [596],
    },

    // ---- basketball player page sections ----
    'bball-impact': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026],
        reads: [...games(['player_impact'], PRO), ...stats(['ncaa_rapm', 'player_value', 'ncaa_player_crosswalk'], COLLEGE)], prs: [470],
        todo: 'college ncaa_rapm had no 2026-27 rows at the 12-02 evidence run',
    },
    'bball-current-impact': {
        leagues: ['nba'], routes: [NBA_PLAYER], reads: games(['current_impact', 'player_impact'], ['nba']), prs: [470], todo: 'nba current_impact had no 2026-27 rows at the 12-02 evidence run',
    },
    'bball-war': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026], reads: stats(['player_war', 'epv_player_seasons']), prs: [470], evidence: [596],
    },
    'bball-career': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026], reads: [...stats(['player_war']), ...games(['player_impact'], PRO)], prs: [470], evidence: [596],
    },
    'bball-player-on-off': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026],
        reads: [...stats(['player_on_off', 'player_wowy']), ...stats(['ncaa_player_crosswalk'], COLLEGE)], prs: [470], evidence: [596],
    },
    'bball-play-types': {
        leagues: ['nba'], routes: [NBA_PLAYER, NBA_PLAYER_2026], reads: stats(['synergy', 'hustle_player', 'matchups_rollup', 'matchups'], ['nba']),
        prs: [470], evidence: [596],
    },
    'bball-inside-the-game': {
        leagues: ['nba'], routes: [NBA_PLAYER, NBA_TEAM],
        reads: stats(['shot_quality', 'gravity', 'leverage', 'handle_scores', 'dunk_scores', 'zone_defense'], ['nba']),
        prs: [731],
        todo: 'The six nba_stats routes answer 500 until the first nightly after the Inside the Game releases are published, so the panels say unavailable. The game report and the WNBA reads are built but held off by SERVED in resources/insideTheGame.ts until sdv-db serves their routes.',
    },

    // ---- basketball game page ----
    'game-story-partial': {
        // no read of its own: 'game-story' reads the game_story_* tables; this only lets a partial story through
        leagues: ['cfb'], routes: ['/game/302450005', '/game/272580024'], reads: [], requires: ['game-story'],
        sources: ['sdv-db cfb.game_story_summary.pbp_partial (else the football fallback in utils/gameStory storyView)'],
        selector: '[data-story-partial]', prs: [858],
        todo: 'no partial story is in sdv-db until the CFB game-story rebuild of 2007-13 and 2024 (42 games), which rides the CFB reprocess; then re-capture the Data API snapshot so pbp_partial is served',
    },
    'bball-gei': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['game_excitement']), sources: ['processor: game_excitement in the /<league>/<id>/process payload (a game not yet ingested)'],
        prs: [470],
    },
    'bball-share-card': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL, NBA_PLAYER, NBA_TEAM],
        reads: stats(['shot_season_players', 'team_strength']),
        sources: ['processor: /<league>/<id>/card.png, /<league>/players/<id>/card.png, /<league>/team/<id>/card.png'],
        // head-only on the game page (no Share button there): the og:image is the card
        selector: 'meta[property="og:image"][content*="/card.png"]', prs: [476],
    },
    'bball-share-builder': {
        // no read of its own: it draws what the page already read (the shooting line, 'bball-team-season''s team_strength
        // row, a final's payload)
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL, NBA_PLAYER, NBA_TEAM],
        reads: [], sources: ["the page's own reads, drawn on a browser canvas"], prs: [796],
    },
    'bball-csv-export': {
        // the line reads nothing of its own; the download reads the game the page reads (an ingested final's rows, else
        // the processor), behind the Plus entitlement
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: [], requires: ['gop-plus'],
        sources: ["the page's own game (Data API final rows or the processor) for /plus/export"], prs: [799],
        todo: "the download needs a Plus session; the line itself renders for any preview viewer with 'gop-plus' on",
    },
    'bball-my-teams': {
        // the bar reads nothing on the server; the browser syncs a Plus viewer's list with /plus/api/teams (SESSION KV)
        leagues: BB, routes: ['/nba/scoreboard', '/mbb/scoreboard'], reads: [], requires: ['gop-plus'],
        sources: ['ESPN scoreboard', 'SESSION KV plus:teams:<email>:<league> (Plus viewers)'], prs: [799],
        todo: 'the bar needs a day with games; an empty day renders none',
    },
    'bball-scatter-extras': {
        leagues: BB, routes: ['/nba/scatter?x=tsPct&y=usgPct', '/wbb/scatter'], reads: [], sources: ['the scatter page\'s own reads'],
        prs: [804],
    },
    'bball-season-search': {
        leagues: BB, routes: ['/nba/search/seasons?pts=2000&ast=500', '/wnba/search/seasons?pts=500', '/wbb/search/seasons?pts=700'],
        reads: games(['player_season_box_rates', 'player_season_stats']), prs: [802],
    },
    'bball-all-time': {
        leagues: BB, routes: ['/nba/all-time/players/pts', '/wnba/all-time/players/reb', '/mbb/all-time/players/ast_pg', '/wbb/all-time/players/pts_per36'],
        reads: games(['player_career_box']), prs: [815],
    },
    'bball-pregame-projection': {
        leagues: BB, routes: [NBA_PREGAME, MBB_PREGAME], reads: games(['rated_priors']), prs: [470],
        todo: 'renders before tip only: replace the sample games once they are played',
    },
    'bball-impact-box': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL],
        reads: [...stats(['game_player_impact', 'game_lineups_used', 'shot_season_players']), ...stats(['player_box'], PRO), ...games(['schedule_crosswalk'], PRO),
            ...stats(['ncaa_player_box', 'ncaa_player_crosswalk'], COLLEGE)],
        prs: [470],
    },
    'bball-ingame-lineups': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: stats(['game_units', 'game_on_off', 'team_season_rates']), requires: ['bball-impact-box'], prs: [470],
    },
    'bball-garbage-time': {
        // finals with garbage time (43 and 44 possessions): the sample finals have none, and the toggle hides without it
        leagues: BB, routes: ['/nba/game/401909279?garbage=out', '/wbb/game/401919954?garbage=out'],
        reads: [...stats(['possessions', 'situational_team_games'], PRO), ...games(['schedule_crosswalk'], PRO), ...stats(['ncaa_possessions', 'ncaa_team_box'], COLLEGE)],
        requires: ['bball-impact-box'], prs: [470],
    },
    'bball-game-flow': {
        leagues: BB, routes: [NBA_FINAL_2, MBB_FINAL], reads: [...stats(['game_flow']), ...games(['schedule_crosswalk'], PRO), ...stats(['ncaa_player_box'], COLLEGE)],
        prs: [470],
    },
    'bball-game-shooting': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: stats(['shot_league_context']), prs: [470],
    },
    'bball-shift-chart': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL],
        reads: [...stats(['game_stints', 'game_player_impact']), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO), ...stats(['ncaa_player_box'], COLLEGE),
            ...games(['ncaa_player_crosswalk'], COLLEGE)],
        prs: [470],
    },
    'bball-shot-filters': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL],
        reads: [...stats(['game_stints']), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO), ...stats(['ncaa_player_box'], COLLEGE),
            ...games(['ncaa_player_crosswalk'], COLLEGE)],
        prs: [470],
    },
    'bball-epv': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL],
        reads: [...stats(['epv_player_games', 'epv_team_games', 'shot_season_players']), ...stats(['epv_plays'], ['nba']),
            ...games(['schedule_crosswalk'], PRO), ...stats(['player_box'], ['nba']), ...games(['player_crosswalk'], ['wnba']),
            ...stats(['ncaa_player_box', 'ncaa_player_crosswalk'], COLLEGE)],
        prs: [470],
    },
    'bball-wp-lenses': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['play_wp']), prs: [470],
    },
    'bball-game-leaders': {
        leagues: BB, routes: [NBA_FINAL_2, MBB_FINAL], reads: games(['player_season_stats']), prs: [470],
    },
    'bball-team-grid': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: [...stats(['team_season_rates', 'team_game_possessions', 'situational_team_games']), ...games(['schedule_crosswalk'], PRO),
            ...stats(['ncaa_team_box'], COLLEGE)],
        sources: ['processor: BB-D31 counted possessions'], prs: [470],
    },
    'bball-situational-box': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: [...games(['game_team_expected']), ...stats(['situational_team_games', 'team_game_possessions']), ...games(['schedule_crosswalk'], PRO),
            ...stats(['ncaa_team_box'], COLLEGE)],
        sources: ['processor: BB-D31 team splits and BB-D40 expected points'], prs: [470],
        todo: 'with bball-team-grid on, its possessions read (the grid\'s) carries these rows; off, this flag reads them itself',
    },
    'bball-player-box-views': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['player_season_stats']), sources: ['processor: BB-D31 player splits'], prs: [470],
    },
    'bball-game-info': {
        leagues: BB, routes: [NBA_FINAL_2, MBB_FINAL],
        // espn_injuries is read for a pro final only (resources/gameInfo.ts); a college game has no injury list
        reads: [...stats(['official_seasons']), ...games(['officials']), ...games(['espn_injuries'], PRO)], sources: ['ESPN: the game summary\'s injuries (pregame, live)'],
        prs: [470],
    },
    // the market panels are Pro's (features.ts BBALL_PRO_FLAGS, owner 2026-12-11): a preview viewer without a Pro tier gets
    // the game page without them, and the test customer's session goes only to /plus and /pro (scripts/lib/journey.mjs).
    // A signed-in admin counts as Pro for them (owner 2026-12-11 23:05 ET), so a reviewer who turned preview on from /admin
    // sees them with no entitlement: no `requires: ['pro']`, whose flag-ready email line would tell them to set one.
    'bball-props': {
        leagues: ['nba', 'wnba', 'mbb'], routes: [NBA_FINAL, MBB_FINAL], reads: games(['player_props'], ['nba', 'wnba', 'mbb']), prs: [470],
        todo: 'a Pro panel: renders only for a viewer whose entitlement opens /pro/odds or a signed-in admin, so the live check finds no root until the evidence job loads the game page with a Pro or admin session',
    },
    'bball-lines': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['game_lines', 'rated_priors']), prs: [470],
        todo: 'a Pro panel: renders only for a viewer whose entitlement opens /pro/odds or a signed-in admin, so the live check finds no root until the evidence job loads the game page with a Pro or admin session',
    },
    'nfl-team-colors': {
        leagues: ['nfl'], routes: ['/nfl/game/401873112', '/nfl/game/401873114', '/nfl/game/401772906'], reads: [],
        sources: ['the game\'s team colours: ESPN header and team_info, through utils/misc.ts pickNflGameColors'],
        selector: null, prs: [841],
        todo: 'no data-flag root: the colours ride every chart island, so read the flag-on shots against production\'s',
    },
    // ACC-2026-0367: the NFL game page's props panel, Pro's like the basketball market panels above (features.ts NFL_PRO_FLAGS)
    'nfl-props': {
        leagues: ['nfl'], routes: ['/nfl/game/401873094'], reads: ['nfl/player_props'], prs: [822],
        todo: 'sdv-db nfl.player_props is not loaded yet (the read 404s and the panel is dropped); and a Pro panel: renders only for a viewer whose entitlement opens /pro/odds or a signed-in admin, so the live check finds no root until the evidence job loads the game page with a Pro or admin session',
    },
    'bball-pbp-controls': {
        leagues: BB, routes: [NBA_FINAL, `${MBB_FINAL}?order=desc`], reads: [], sources: ['the page\'s own plays'], prs: [470],
    },
    'bball-latest-strip': {
        leagues: BB, routes: [NBA_FINAL], reads: [], sources: ['the page\'s own plays; refetches the page every 30 s while live'], prs: [470],
        gates: ['live-game-check'], todo: 'renders only on a live game: the sample page is a final, so P3 needs a live game id',
    },

    // ---- football and shared ----
    'usage-leaderboard': {
        // this season: a reader without Plus (the job's) is redirected from any other season to it (utils/plus.ts usageTeaserDefault)
        leagues: ['cfb', 'nfl'], routes: ['/year/2026/players/usage', '/nfl/year/2026/players/usage'],
        // the college board also needs the season's FBS list (team_summaries): no list, no board
        reads: ['cfb/usage_players', 'cfb/team_summaries', 'nfl/usage_players'],
        gates: ['owner-decision'], prs: [813],
    },
    'slate-sorts': {
        leagues: ['cfb'], routes: ['/', '/?sort=quality', '/?sort=wp'], reads: ['cfb/team_summaries'],
        sources: ['ESPN scoreboard'], gates: ['live-game-check'], prs: [568],
    },
    'nfl-turnover-luck': {
        // a Plus board: promoting it with 'gop-plus' on puts it behind the Plus card
        leagues: ['nfl'], routes: ['/nfl/year/2025/teams/turnover-luck', '/nfl/year/2021/teams/turnover-luck'], reads: ['nfl/team_summaries'],
        gates: ['owner-decision'], prs: [723],
        todo: "while 'gop-plus' is in preview a preview viewer without Plus is sent to the Plus card, so the live check needs a Plus session; promoted while 'gop-plus' is on, purge PAGE_CACHE_TAG (cached season team pages still show the Five Factors Expected and Luck rows)",
    },
    'nfl-weekly-leaders': {
        // the week boards' rows are ESPN's per-game rows; the season boards' are the nflverse-built season tables, so a
        // week's volumes and EPA are not the season board's split by week
        leagues: ['nfl'],
        routes: ['/nfl/year/2025/players/passing?week=1', '/nfl/year/2025/players/rushing?week=13', '/nfl/year/2012/players/receiving?week=9', '/nfl/year/2025/type/2/week/13'],
        reads: ['nfl/adv_passing', 'nfl/adv_rushing', 'nfl/adv_receiving', 'nfl/espn_player_box', 'nfl/espn_schedule', 'nfl/passing', 'nfl/rushing', 'nfl/receiving'],
        gates: ['owner-decision'], prs: [760],
        todo: 'before 2014 the per-game rows name players as nflverse does ("T.Brady"), so their links come only from the season tables by team and name: a name two of a team\'s players share there (2012 Dallas\'s two "D.Bryant"), or one the season row spells otherwise ("T.Duckett" for "T.J. Duckett"), is unlinked',
    },
    'nfl-leaderboard-consistency': {
        leagues: ['nfl'],
        routes: ['/nfl/year/2025/players/passing?sort=EPAplay_sd', '/nfl/year/2025/players/receiving?sort=boom_rate', '/nfl/year/2008/players/rushing?sort=EPAplay_p10'],
        reads: ['nfl/passing', 'nfl/rushing', 'nfl/receiving'],
        gates: ['owner-decision'], prs: [760],
        todo: 'the column glossary (metric help) is the college one and stays off on the NFL boards, so the NFL columns have no explainer yet',
    },
    'nfl-leaderboard-division-filter': {
        leagues: ['nfl'],
        routes: ['/nfl/year/2025/players/passing?conference=afc-east', '/nfl/year/2025/players/receiving?conference=nfc', '/nfl/year/2002/players/rushing?conference=nfc-south'],
        reads: ['nfl/team_summaries', 'nfl/passing', 'nfl/rushing', 'nfl/receiving'],
        gates: ['owner-decision'], prs: [760],
    },
    'leaderboards-v2': {
        leagues: ['cfb', 'nfl'],
        routes: ['/year/2025/teams/offensive', '/nfl/year/2025/teams/offensive?conference=afc', '/nfl/year/2025/players/passing?sort=EPAplay&qualified=all', '/year/2025/players/receiving?sort=EPAplay'],
        // the averages, the Plays column's `<metric>_n` and the All Players read of the unranked rows
        reads: ['cfb/league_averages', 'nfl/league_averages', 'cfb/team_summaries', 'nfl/team_summaries', 'cfb/passing', 'cfb/rushing', 'cfb/receiving', 'nfl/passing', 'nfl/rushing', 'nfl/receiving'],
        gates: ['owner-decision'], prs: [859],
        todo: 'sdv-db publishes no `<metric>_n` for the opponent-adjusted ratings or the margins, so the Plays column shows only on the other offensive and defensive sorts',
    },
    'nfl-ngs': {
        // the season board is free; a week's board is a Plus page while 'gop-plus' is on
        leagues: ['nfl'], routes: ['/nfl/year/2025/ngs/passing', '/nfl/year/2025/ngs/receiving', '/nfl/year/2019/ngs/rushing'],
        reads: ['nfl/ngs_passing', 'nfl/ngs_receiving', 'nfl/ngs_rushing', 'nfl/team_info'],
        gates: ['owner-decision', 'counsel-ngs-licensing'], prs: [738],
        todo: 'NGS is NFL-owned data: counsel (ACC-2026-0185) answers whether Plus may show the weekly NGS boards before this goes on with gop-plus',
    },
    'nfl-playoff-picture': {
        leagues: ['nfl'], routes: ['/nfl/playoff-picture', '/nfl/playoff-picture?view=seeds', '/nfl/playoff-picture?view=bracket'],
        reads: ['nfl/season_sims', 'nfl/season_standings'], gates: ['owner-decision'], prs: [761],
        todo: 'needs sdv-db #382 merged and deployed, then its first production run and the 2020-2025 final snapshots the season select offers (an owner ask with a timeline); until then a preview viewer gets the 503 page',
    },
    'football-best-games': {
        leagues: ['cfb', 'nfl'], routes: ['/best-games', '/nfl/best-games', '/game/401760426', '/nfl/game/401772834'],
        reads: ['cfb/game_excitement', 'cfb/schedule', 'nfl/game_excitement', 'nfl/espn_schedule'], gates: ['owner-decision'], prs: [814],
    },
    'form': {
        leagues: ['cfb', 'nfl'], routes: ['/year/2026/form', '/year/2026/form?view=improved&window=300-prev', '/nfl/year/2026/form', '/nfl/year/2026/form?unit=play&view=coldest'],
        reads: ['cfb/rolling_windows', 'cfb/team_summaries', 'nfl/rolling_windows', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [865],
    },
    'league-multiples': {
        leagues: ['cfb', 'nfl'], routes: ['/charts/league?season=2025&conference=sec', '/charts/league?metric=margin&conference=big-ten', '/nfl/charts/league?season=2025&conference=nfc-south', '/nfl/charts/league?metric=def'],
        reads: ['cfb/team_opponent_splits', 'cfb/team_summaries', 'cfb/team_info', 'nfl/team_opponent_splits', 'nfl/team_summaries', 'nfl/team_info'], gates: ['owner-decision'], prs: [867],
    },
    'rankings-analytics': {
        // a past week's free poll table, then the Plus views: while 'gop-plus' and 'plus-teasers' are in preview, a preview
        // viewer without Plus (the job) gets the teasers
        leagues: ['cfb', 'nfl'], routes: ['/rankings?poll=ap&season=2025&week=final', '/rankings?view=movement&poll=ap&season=2026', '/rankings?view=gop&poll=cfp&season=2026', '/nfl/rankings'],
        reads: ['cfb/poll_analytics', 'cfb/poll_week_summary', 'cfb/ratings_weekly', 'nfl/ratings_weekly'], gates: ['owner-decision'], prs: [870],
    },
    'champions': {
        leagues: ['cfb', 'nfl'], routes: ['/history/champions', '/nfl/history/champions'],
        reads: ['cfb/schedule', 'nfl/schedule', 'nfl/espn_schedule'], gates: ['owner-decision'], prs: [860],
    },
    'pregame-talent': {
        leagues: ['cfb'], routes: ['/game/401874396', '/game/401874432'], reads: ['cfb/team_talent'], gates: ['owner-decision'], prs: [863],
        todo: 'the sample routes are 2026 bowl games, pregame only until they kick off (2026-12-31, 2027-01-02): swap in a scheduled game after',
    },
    'pregame-models': {
        leagues: ['cfb'], routes: ['/game/401874396', '/game/matchup?awaySeason=2025&awayTeamId=61&homeSeason=2025&homeTeamId=333', '/game/matchup?awaySeason=2019&awayTeamId=99&homeSeason=2026&homeTeamId=194'],
        reads: ['cfb/fpi_weekly', 'cfb/recruiting_proj'], gates: ['owner-decision'], prs: [869],
        todo: 'the sample game is a 2026 bowl, pregame only until it kicks off (2026-12-31): swap in a scheduled game after. '
            + 'cfb.recruiting_proj has no 2026 rows yet, so a 2026 team has no projected wins. After the gop-plus flip, check the 2025 matchup signed out: FPI, then the Plus card in place of the projected wins',
    },
    'nfl-situational': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/teams/situational', '/nfl/year/2021/teams/situational'], reads: ['nfl/team_summaries'],
        gates: ['owner-decision'], prs: [723],
        todo: "while 'gop-plus' is in preview a preview viewer without Plus is sent to the Plus card, so the live check needs a Plus session",
    },
    'nfl-defense-vs-position': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/teams/position-defense', '/nfl/year/2012/teams/position-defense'], reads: ['nfl/defense_vs_position'],
        gates: ['owner-decision'], prs: [759],
        todo: "a Plus board: while 'gop-plus' is in preview a preview viewer without Plus is sent to the Plus card, so the live check needs a Plus session",
    },
    'nfl-deserved-wins': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/teams/deserved-wins', '/nfl/year/2010/teams/deserved-wins'], reads: ['nfl/team_summaries'],
        gates: ['owner-decision'], prs: [759],
        todo: "a Plus board: while 'gop-plus' is in preview a preview viewer without Plus is sent to the Plus card, so the live check needs a Plus session",
    },
    'nfl-drive-efficiency': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/teams/drive-efficiency', '/nfl/year/2015/teams/drive-efficiency'], reads: ['nfl/team_summaries', 'nfl/team_tendencies'],
        gates: ['owner-decision'], prs: [759],
        todo: "a Plus board without the opponent-adjusted drive rating until an NFL producer publishes fei_*; while 'gop-plus' is in preview the live check needs a Plus session",
    },
    'nfl-pass-direction': {
        leagues: ['nfl'], routes: ['/nfl/year/2026/team/12', '/nfl/year/2025/team/26', '/nfl/year/2006/team/12'], reads: ['nfl/espn_pbp?season={season}'],
        gates: ['owner-decision'], prs: [801],
    },
    'player-pass-direction': {
        leagues: ['cfb', 'nfl'], routes: ['/players/5141629?season=2026', '/nfl/players/3139477?season=2025'],
        reads: ['cfb/pbp?season={season}', 'nfl/espn_pbp?season={season}'], gates: ['owner-decision'], prs: [811],
    },
    'nfl-player-war': {
        // Patrick Mahomes (QB) and Davante Adams (WR) season views
        leagues: ['nfl'], routes: ['/nfl/players/3139477?season=2025', '/nfl/players/16800?season=2024'],
        reads: ['nfl/player_war'], gates: ['owner-decision'], prs: [854],
        todo: 'sdv-db catalogs and loads nfl.player_war (#415) but does not serve it yet (CATALOG_WITHOUT_SERVED_TABLE): the '
            + 'schema-snapshot PR that adds it to the generated routes must land and deploy; until then the read 404s and the block says no WAR',
    },
    'player-profile-tiles': {
        // the rushing half reads the season rushing row the page already loads (players/<id>/seasons); this adds usage_players
        leagues: ['cfb', 'nfl'], routes: ['/players/5197065?season=2025', '/nfl/players/3117251?season=2025'],
        reads: ['cfb/usage_players', 'nfl/usage_players'], gates: ['owner-decision'], prs: [855],
    },
    'nfl-projected-schedule': {
        // the remaining games render only while the season is on; a past season shows its finals
        leagues: ['nfl'], routes: ['/nfl/year/2026/team/12', '/nfl/year/2026/team/26', '/nfl/year/2025/team/12'], reads: ['nfl/team_summaries'],
        sources: ['ESPN schedule'], gates: ['owner-decision', 'live-game-check'], prs: [803],
    },
    'nfl-slate-sorts': {
        leagues: ['nfl'], routes: ['/nfl', '/nfl?sort=quality', '/nfl?sort=wp'], reads: ['nfl/team_summaries'],
        sources: ['ESPN scoreboard'], gates: ['live-game-check'], prs: [803],
    },
    'nfl-disagreed-results': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/type/2/week/10', '/nfl/year/2024/type/3/week/1'], reads: ['nfl/paper_index_games'],
        gates: ['owner-decision'], prs: [759],
    },
    'cfb-turnover-luck': {
        // a Plus board: promoting it with 'gop-plus' on puts it behind the Plus card
        leagues: ['cfb'], routes: ['/year/2025/teams/turnover-luck', '/year/2012/teams/turnover-luck'], reads: ['cfb/team_summaries'],
        gates: ['owner-decision'], prs: [729],
        todo: "while 'gop-plus' is in preview a preview viewer without Plus is sent to the Plus card, so the live check needs a Plus session; promoted while 'gop-plus' is on, purge PAGE_CACHE_TAG (cached season team pages still show the Five Factors Expected and Luck rows)",
    },
    'cfb-situational': {
        // a Plus board: promoting it with 'gop-plus' on puts it behind the Plus card
        leagues: ['cfb'], routes: ['/year/2025/teams/situational', '/year/2012/teams/situational'], reads: ['cfb/team_summaries'],
        gates: ['owner-decision'], prs: [758],
        todo: "while 'gop-plus' is in preview a preview viewer without Plus is sent to the Plus card, so the live check needs a Plus session",
    },
    'cfb-fourth-downs': {
        leagues: ['cfb'], routes: ['/year/2025/teams/fourth-downs', '/year/2012/teams/fourth-downs'], reads: ['cfb/team_tendencies', 'cfb/team_summaries'],
        gates: ['owner-decision'], prs: [758],
    },
    'cfb-plus-fourth-downs': {
        // a /plus page: the evidence job loads it signed in as the test customer (scripts/lib/journey.mjs, the JOURNEY_KEY secret)
        leagues: ['cfb'], routes: ['/plus/fourth-downs?season=2025'], reads: ['cfb/team_tendencies', 'cfb/team_summaries'],
        // its caption points at the free college Fourth Downs board, so that board goes first
        requires: ['gop-plus', 'cfb-fourth-downs'], gates: ['owner-decision'], prs: [758],
        todo: "a /plus page: not measured until the JOURNEY_KEY secret gives the evidence job the test customer's Plus session; promoting it opens nothing until 'gop-plus' is on",
    },
    'plus-teasers': {
        // the teaser renders only for a reader without Plus once 'gop-plus' is on: a preview viewer gets it on a Plus board
        leagues: ['cfb', 'nfl'], routes: ['/year/2025/teams/turnover-luck', '/all-time/players/passing', '/nfl/year/2025/teams/situational'],
        reads: [], sources: ["no read of its own: the boards' reads (team_summaries, the Plus boards' tables, the all-time read)"],
        requires: ['gop-plus'], gates: ['owner-decision'], prs: [770],
        todo: "SEO plan option B (owner, 2026-12-11): promote with 'gop-plus'. After the flip, check a gated board as anonymous answers 200 with #plus-teaser and the sitemap lists it",
    },
    'prediction-tracker': {
        leagues: ['cfb', 'nfl', ...BB], routes: ['/predictions', '/nfl/predictions', '/nba/predictions', '/mbb/predictions'],
        reads: ['cfb/team_summaries', 'nfl/team_summaries', ...games(['rated_priors'])], sources: ['KV: pred:v1: (the 30-minute pregame snapshot)'],
        gates: ['enough-settled-games'], prs: [542],
    },
    'source-switch': {
        leagues: ['cfb', 'nfl', ...BB], routes: [CFB_FINAL, NBA_FINAL], reads: [],
        sources: ['processor: GET /{league}/{id}/sources and ?source='], selector: null,
        gates: ['alternate-adapter-check'], prs: [312],
        todo: 'admin-only control: a preview viewer sees nothing, so the live check has no root to find',
    },
    'about-page': {
        leagues: ['site'], routes: ['/about'], reads: [], sources: ["the page's own copy"], gates: ['owner-decision'], prs: [376],
    },
    'pwa': {
        // the install line is hidden until the browser offers an install (or on iOS), so its root is found, not seen
        leagues: ['site'], routes: ['/', CFB_FINAL], reads: [],
        sources: ['static files: public/app.webmanifest, public/sw.js, public/offline.html',
            "the middleware's X-GOP-Offline header on a settled final (utils/pwa.ts)"],
        gates: ['owner-decision'], prs: [825],
        todo: 'before promotion: signed out of /admin (an admin render is never kept), install from Android Chrome and iOS Safari, '
            + 'then read a final game offline in each; after the promoting deploy, purge-game-cache tags=league-flip',
    },
    'web-push': {
        // the bell renders only with the VAPID public key set and on a game that has not finished, and stays hidden until
        // the browser shows it has push, so no sample page can show it: the final is measured to show the page unchanged
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL], reads: [], selector: null,
        sources: ["ESPN's game summary (the cron's final check)", 'KV: ESPN_API_CACHE push:watch:* follows',
            'secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY; WEB_PUSH_SEND (go-live switch)'],
        requires: ['pwa'], gates: ['owner-decision'], prs: [827],
        todo: 'before promotion: set the VAPID pair, follow a game from an installed app on Android Chrome and iOS (16.4+), '
            + 'set WEB_PUSH_SEND=1 and see the final arrive; for scale, key follows by kickoff (the list reads 5,000 at most, '
            + 'sorted by subscription) and read finals from the scoreboard (one call a league, not a summary a game), and bound '
            + 'follows made from fabricated endpoints (Turnstile on a first follow, or a global cap); '
            + 'after the promoting deploy, purge-game-cache tags=league-flip',
    },
    'plus-gold-logo': {
        // the gold shield shows only in a browser signed into Plus; the job's sampled pages are read without the hint, so
        // they show the blue shield and the swap script, which is what a reader without Plus gets (a game page has its own header, GameHeader, with no site logo)
        leagues: ['site'], routes: ['/', '/glossary'], reads: [],
        sources: ['static: /assets/img/favicon-plus.svg', 'localStorage: gop:plus (the Plus hint, utils/plusLogo.ts)'],
        gates: ['owner-decision'], prs: [844],
        todo: 'before promotion: sign into Plus on a phone and a desktop browser, check the gold shield on a cached page and '
            + 'on /plus, then sign out and check it turns blue; after the promoting deploy, purge-game-cache tags=league-flip',
    },
    'agent-demo': {
        leagues: ['cfb'], routes: ['/for/agents', '/for/agents?player=4428993&season=2025'], reads: [],
        sources: ['links into the free player and team pages; no read of its own'], prs: [469],
    },
    'pro': {
        leagues: ['cfb'], routes: ['/pricing'], reads: [UNKNOWN],
        sources: ['R2: PRO_BUCKET (gop-pro files)', 'KV: entitlements'], gates: ['owner-decision'], prs: [381],
        todo: 'list the Data API tables and gop-pro files behind /pro/** profiles; most pages need a live entitlement',
    },
    'pro-odds': {
        leagues: ['site'], routes: ['/pro/odds'], reads: [], sources: ['R2: pro/odds/odds.json (gop-pro odds.py)'],
        requires: ['pro'], prs: [516], todo: 'needs a Pro entitlement to render: measured when the evidence job\'s test customer (the JOURNEY_KEY secret) holds a Pro tier; otherwise the preview cookie alone is redirected to /pricing, which the job leaves not measured',
    },
    'lean-game-html': {
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL, '/nfl/game/401772944'], reads: [],
        sources: ["the game page's own processor read (the settled-final copy), again from /game/<id>/spans.json"],
        // the Team Stats island whose props name spans.json
        selector: 'astro-island[props*="spansUrl"]', prs: [687],
        // the three promotion todos, closed in #787 (test/leanGameHtml.test.ts):
        // (1) bound to its render: spansUrl carries the page's CACHE_GENERATION, source and a digest of the spans it left
        //     out (routes/gameSpans.ts spansBinding); another generation, another pin, an older generation's fallback copy
        //     or a body with another digest (a copy rewritten in place) is a 409, never stored
        // (2) Worker CPU: a 200 is cached as the page is (a year for a final, tags game-completed and html), so a game's
        //     spans.json reaches the Worker once per colo and binding, not on every pick. Local workerd (astro preview, 10
        //     loads each of 3 finals, 235-254 KB): a miss is a 141-207 ms median wall before, 124-162 ms after, and the
        //     200 now carries Cloudflare-CDN-Cache-Control max-age=31449600 and Cache-Tag game-completed,html. Miniflare
        //     has no Workers Caching, so a hit is not measurable locally; production cpuTimeMs needs /preview traffic,
        //     which it has not had
        // (3) demoting the flag, or removing the route: purge-game-cache with tags=game-completed once the deploy is out
        //     (CLAUDE.md, Feature flags; features.ts says so beside the flag). purge-game's ids and a source pin change
        //     clear each game's spans.json with its page
        evidence: [787],
    },
    'deserved-wins-sort': {
        leagues: ['cfb'], routes: ['/year/2025/teams/deserved-wins?sort=deserved_wins', '/year/2025/teams/deserved-wins?sort=paper_index_wins'],
        reads: [], sources: ["the board's own cfb/team_summaries rows (no new read)"],
        prs: [GOP_INBOX_PR],
    },
    'quarter-heat-matrix': {
        leagues: ['cfb', 'nfl'], routes: [`${CFB_FINAL}#period-matrix`, '/nfl/game/401772944#period-matrix'], reads: [],
        sources: ['processor: GET /{league}/{id}/process (advBoxScoreSpans, advBoxScore)'], gates: ['owner-decision'], prs: [864],
    },
    'game-drive-summary': {
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL, '/nfl/game/401772944'], reads: [], sources: ['processor: GET /{league}/{id}/process (driveSummary)'],
        gates: ['owner-decision'], prs: [812, 836, 840],
    },
    'chart-builder-players': {
        // back to preview 2026-12-13 until Plus launches; promoting it with 'gop-plus' on puts player charts behind the Plus card
        leagues: ['cfb', 'nfl'], routes: ['/charts/builder?entity=player&category=passing&season=2026', '/nfl/charts/builder?entity=player&category=passing'],
        reads: ['cfb/passing', 'cfb/rushing', 'cfb/receiving', 'nfl/passing', 'nfl/rushing', 'nfl/receiving'],
        selector: '#builder-entity', gates: ['owner-decision'], prs: [567, 836],
    },
    'game-drive-filters': {
        leagues: ['cfb', 'nfl'], routes: ['/game/401869533', '/nfl/game/401873108'], reads: [],
        sources: ["the game page's own payload (its drives and plays)"],
        prs: [GOP_INBOX_PR],
    },
    'decision-in-team-stats': {
        leagues: ['cfb', 'nfl'], routes: ['/game/401869546', '/nfl/game/401873108'], reads: [],
        sources: ["the game page's own payload (the plays' Fourth Down Bot cards)"],
        prs: [GOP_INBOX_PR],
    },
    'football-count-grouping': {
        // a player board (the all-time boards share its table), a team page's player tables, a career page's Career row
        leagues: ['cfb', 'nfl'],
        routes: ['/year/2025/players/passing', '/nfl/year/2025/players/rushing', '/nfl/year/2025/team/12', '/nfl/players/3139477'],
        reads: [], sources: ["each surface's own rows (no new read)"],
        prs: [842],
    },
    'print-export': {
        // a board (tables only: Print), a team page and its NFL twin (radar PNGs), the Matchup Builder (radar PNGs)
        leagues: ['cfb', 'nfl'],
        routes: ['/year/2025/teams', '/year/2025/team/333', '/game/matchup', '/nfl/year/2025/team/12'],
        reads: [], sources: ["each surface's own rendered tables and charts (no new read)"],
        prs: [854],
    },
    'static-wp-line': {
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL, '/nfl/game/401772944'], reads: [],
        sources: ["the game page's own payload (GEI, odds, the WP plays) and the season's GEI ladder it already reads"],
        prs: [688],
    },
    'gop-plus': {
        // Promoting this takes the routes after /pricing from free readers (#720): they go to the Plus card without Plus.
        // (one board stands for the three college and two NFL boards; a card names at most 4 routes)
        leagues: ['cfb', 'nfl'], routes: ['/pricing', '/year/2025/teams/deserved-wins', '/search/seasons', '/all-time/players/passing'],
        reads: [], sources: ['KV: saved teams', 'the game page\'s payload (CSV export)'],
        gates: ['owner-decision'], prs: [541, 720, 721],
        todo: "promoting this also opens the NFL fourth-down view ('nfl-fourth-down', on since #742), which no card checks: look at /plus/fourth-downs?league=nfl&season=2025 with a Plus session first (the nightly journey's test customer has one)",
    },
    'admin-accounts': {
        // owner-only, behind the admin login: no public route renders it, and no preview viewer without an owner session sees it
        leagues: ['site'], routes: ['/admin/login'], reads: [],
        sources: ['KV: GOP_ADMIN admin:account:<user> and admin:sessver:<user>', 'the ADMIN_ACCOUNTS secret'],
        selector: null, gates: ['owner-decision'], prs: [767],
        todo: 'before promotion: the owner adds a reviewer, signs in as them through the first-sign-in password change, '
            + 'resets and removes them, and checks each step in the Audit tab; then the README calls admin-accounts.ps1 break-glass only',
    },
    'cfb-matchup-builder-v2': {
        // neutral (the default), Ohio State hosting Texas, and Georgia hosting Alabama from the away side
        leagues: ['cfb'],
        routes: ['/game/matchup?awaySeason=2025&awayTeamId=87&homeSeason=2025&homeTeamId=2390',
            '/game/matchup?awaySeason=2025&awayTeamId=251&homeSeason=2025&homeTeamId=194&site=home',
            '/game/matchup?awaySeason=2025&awayTeamId=61&homeSeason=2025&homeTeamId=333&site=away'],
        reads: ['cfb/ratings'],
        prs: [855],
    },
    'cfb-ratings-shelf': {
        // the TeamCard's own team_summaries row: the flag adds no read
        leagues: ['cfb'], routes: ['/year/2025/team/333', '/year/2025/team/2390'], reads: [],
        sources: ['the TeamCard\'s team_summaries row (net_adj_epa, net_adj_epa_rank)'],
        prs: [855],
        todo: 'SRS and Elo rows wait on a source the stack publishes itself (no table serves an SRS; the schedule Elo is not ours)',
    },
};
