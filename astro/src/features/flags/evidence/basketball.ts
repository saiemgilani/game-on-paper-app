import { ledgerColumns } from '../../../utils/collegeLedger.mjs';
import type { FlagName } from '../registry';
import { BB, PRO, COLLEGE, stats, games, namespace, NBA_TEAM, MBB_TEAM, WNBA_TEAM, NBA_PLAYER, NBA_PLAYER_2026, WNBA_PLAYER, NBA_FINAL, NBA_FINAL_2, MBB_FINAL, NBA_PREGAME, MBB_PREGAME, BASKETBALL_SIGNOFF, CBB_INBOX_PR, type FlagEvidence } from './shared';

export const basketball = {
    // ---- the four basketball leagues (namespaces gated in middleware) ----
    'nba': {
        // the root (data-flag={league}) is on the landing and the teams index; team, player and game pages read through it
        leagues: ['nba'], routes: ['/nba', '/nba/teams'], reads: namespace('nba'),
        sources: ['processor: GET /nba/<id>/process (games not in the Data API)'],
        gates: [BASKETBALL_SIGNOFF], prs: [312], evidence: [595, 597],
    },
    'wnba': {
        // the player page and the board's Season vs Current view carry 'wnba-current-impact' ('on' since NM-0434)
        leagues: ['wnba'], routes: ['/wnba', '/wnba/teams', WNBA_PLAYER, '/wnba/leaderboards?season=2026&board=impact&impact=current'], reads: namespace('wnba'),
        selectors: {
            [WNBA_PLAYER]: '#impact-current_impact[data-flag="wnba-current-impact"] td:not(:empty)',
            '/wnba/leaderboards?season=2026&board=impact&impact=current': 'body:has(#lb-impact option[data-flag="wnba-current-impact"]:checked) #lb-table[data-board="impact"]',
        },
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
    'bball-hub-trending': {
        leagues: BB, routes: ['/nba', '/mbb'], reads: games(['schedule', 'rated_priors', 'player_box']), requires: ['bball-hub'], prs: [1019],
    },
    'bball-hub-dashboards': {
        leagues: BB, routes: ['/nba?follow=25', '/mbb?follow=150'],
        reads: [...stats(['player_war', 'team_strength']), ...stats(['season_standings'], PRO), ...games(['schedule'])],
        requires: ['bball-hub'], prs: [461],
    },

    // ---- basketball season boards (own routes) ----
    'bball-best-games': {
        leagues: BB, routes: ['/nba/best-games', '/mbb/best-games'],
        reads: [...games(['game_excitement', 'schedule']), ...stats(['team_group_seasons', 'group_seasons'], COLLEGE)], prs: [470, 902], evidence: [596],
    },
    'bball-daily': {
        leagues: PRO, routes: ['/nba/daily', '/wnba/daily'], reads: games(['current_impact', 'player_impact', 'game_lines'], PRO), prs: [945],
    },
    'bball-mini-games': {
        leagues: PRO, routes: ['/nba/play', '/wnba/play'], reads: stats(['player_stats_base', 'player_bio'], PRO), prs: [1059],
    },
    'bball-bracketology': {
        leagues: COLLEGE, routes: ['/mbb/bracketology', '/wbb/bracketology'],
        reads: stats(['season_sims', 'bracketology', 'team_resume'], COLLEGE), prs: [470], evidence: [596],
    },
    'bball-bracketology-odds': {
        leagues: COLLEGE, routes: ['/mbb/bracketology', '/wbb/bracketology'],
        reads: stats(['season_sims'], COLLEGE), requires: ['bball-bracketology'], prs: [810],
        todo: 'the round columns fill from the first daily snapshot after the sdv-db deploy and are null from the first tournament game on; the section hides while they are null',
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
        prs: [470, 1105],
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
    'bball-spread-chart': {
        leagues: BB, routes: ['/mbb/leaderboards?season=2026', '/nba/leaderboards?season=2027&qualified=all'], reads: [], sources: ['static: the board’s own rows'],
        requires: ['bball-leaderboards-v2'], prs: [1019],
    },
    'bball-report-card': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026], reads: [], sources: ['static: the player page’s own reads'],
        requires: ['bball-shot-profile', 'bball-play-types'], prs: [1019],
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
        // the pages are the site's; what only the flag renders is the Header's Tools link to the league's copy ('task-navigation'
        // moves that link into its own menu, without its dropdown class)
        selector: 'a[href$="/changelog"]:not([href="/changelog"])', prs: [853],
    },
    'bball-impact-scatter': {
        leagues: PRO, routes: ['/nba/scatter?season=2027', '/nba/scatter?season=2027&view=teams', '/wnba/scatter'],
        reads: [...games(['player_impact'], PRO), ...stats(['team_strength'], PRO)], prs: [470, 1105], evidence: [596],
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
        reads: stats(['coach_careers', 'coach_seasons'], PRO), prs: [470, 902], evidence: [596],
    },
    // NM-0408: 2024-25, a finished college season
    'bball-college-coaches': {
        leagues: COLLEGE, routes: ['/mbb/coaches', '/mbb/coaches?season=2025', '/wbb/coaches?season=2025&board=four-factors'],
        reads: stats(['coach_careers', 'coach_seasons'], COLLEGE), prs: [826, 902],
    },
    'bball-series': {
        leagues: BB, routes: ['/nba/series?season=2025', '/nba/series/2025-11-25', '/mbb/tournaments?season=2025'],
        reads: [...games(['playoff_series_games', 'playoff_series_teams', 'playoff_series_players'], PRO),
            ...games(['tournament_run_games', 'tournament_run_teams', 'tournament_run_players'], COLLEGE)],
        prs: [506], evidence: [596],
    },
    'bball-bracket-picker': {
        leagues: COLLEGE, routes: ['/mbb/bracketology/pick', '/wbb/bracketology/pick'],
        reads: [...stats(['season_sims', 'bracketology'], COLLEGE), ...games(['rated_priors'], COLLEGE)], requires: ['bball-bracketology'], prs: [1050],
    },
    'bball-early-events': {
        leagues: COLLEGE, routes: ['/mbb/tournaments/early?season=2026', '/mbb/tournaments/early/2026-southwest-maui-invitational'],
        reads: [...games(['schedule', 'rated_priors'], COLLEGE), ...stats(['team_strength'], COLLEGE)], prs: [1040],
    },
    'bball-blended-rating': {
        leagues: COLLEGE, routes: ['/mbb/players/rating', '/mbb/players/rating?season=2026&class=fr', '/wbb/players/rating', '/wbb/leaderboards?board=teams'], reads: [], sources: ['a saved copy, static/<league>-blended-rating.json (python/tools/build_blended_rating.py)'], requires: ['bball-leaderboards-v2'], prs: [1108, 1112],
    },
    'bball-ncaa-history': {
        leagues: COLLEGE, routes: ['/mbb/tournaments/ncaa', '/wbb/tournaments/ncaa?season=1987'],
        reads: games(['ncaa_tournament_games'], COLLEGE), prs: [1130],
    },
    'bball-playoff-scorers': {
        leagues: ['nba'], routes: ['/nba/series/scorers?season=2026', '/nba/series/scorers?view=windows&season=2026'],
        reads: [...games(['playoff_series_players', 'player_crosswalk'], ['nba']), ...stats(['team_season_rates'], ['nba'])], prs: [1048],
    },
    'bball-draft-board': {
        leagues: COLLEGE, routes: ['/mbb/draft?season=2025', '/mbb/draft?view=board', '/mbb/draft?view=seasons&season=2025', '/wbb/draft?season=2025'],
        reads: [...games(['draft'], PRO), ...stats(['player_value'], COLLEGE)], prs: [1075],
    },
    'bball-lineup-builder': {
        leagues: ['nba'], routes: ['/nba/lineups/build?ids=1629008,1628369,1627759,1628401', '/nba/lineups/build?team=BOS'],
        reads: [...games(['current_impact', 'player_impact'], ['nba']), ...stats(['player_play_styles', 'lineup_seasons'], ['nba'])], requires: ['bball-current-impact'], prs: [1029, 1063],
    },
    'bball-lineup-finder': {
        leagues: BB, routes: ['/nba/lineups/find?team=1610612738&season=2026&players=1628369,1627759', '/mbb/lineups/find?team=150&season=2026', '/nba/lineups/find?team=1610612738&season=2026&left=5&score=close'],
        reads: [...stats(['game_lineups_used', 'team_strength']), ...stats(['shot_player_games', 'shot_season_players', 'possessions', 'shot_lineups', 'player_on_off'], PRO), ...stats(['ncaa_player_box', 'ncaa_possessions'], COLLEGE)], prs: [1029, 1074, 1092],
    },
    'bball-lineup-grid': {
        leagues: BB, routes: ['/nba/lineups/find?team=1610612738&season=2026&players=1628369,1627759&with=10', '/mbb/lineups/find?team=150&season=2026', '/nba/team/1610612738?season=2026&p=1628369&s=on&p=1627759&s=off#lineup-shots'],
        reads: [...stats(['game_lineups_used', 'team_strength']), ...stats(['shot_player_games', 'shot_season_players', 'player_on_off', 'shot_lineups'], PRO), ...stats(['ncaa_player_box'], COLLEGE)], requires: ['bball-lineup-finder', 'bball-lineup-shotchart'], prs: [1314],
    },
    'bball-lineup-sizes': {
        leagues: BB, routes: ['/nba/lineups/find?team=1610612738&season=2026&players=1628369&unit=4', '/mbb/lineups/find?team=150&season=2026&unit=3', '/nba/team/1610612738?season=2026&unit=4#lineups', '/nba/leaderboards?season=2026&board=lineups&unit=4'],
        reads: [...stats(['game_lineups_used', 'team_strength', 'lineup_seasons']), ...stats(['shot_player_games', 'shot_season_players'], PRO), ...stats(['ncaa_player_box'], COLLEGE)], prs: [1324],
    },
    'bball-player-table': {
        leagues: ['nba', 'wnba'], routes: ['/nba/players/table?seasons=2026,2025&stats=pts,ts,usg,rim,bpm&show=pct&min=1000', '/wnba/players/table?seasons=2026'],
        reads: [...stats(['player_stats_advanced', 'player_stats_base', 'player_shot_zones', 'player_bio'], PRO), ...stats(['player_play_styles'], ['nba']), ...games(['player_impact'], PRO)], prs: [1029],
    },
    'bball-team-tonight': {
        leagues: ['nba'], routes: ['/nba/teams/tonight'],
        reads: [...games(['current_impact', 'player_impact', 'espn_injuries', 'player_crosswalk'], ['nba']), ...stats(['player_stats_advanced'], ['nba'])], requires: ['bball-current-impact'], prs: [1029],
    },
    'bball-past-ratings': {
        leagues: PRO, routes: ['/nba/players/ratings', '/nba/players/ratings?season=2024&date=2024-01-02', '/wnba/players/ratings'],
        reads: games(['current_impact', 'player_impact'], PRO), requires: ['bball-current-impact', 'wnba-current-impact'], prs: [1149],
    },
    'bball-trade-builder': {
        leagues: ['nba'], routes: ['/nba/teams/trade', '/nba/teams/trade?team=BOS&with=LAL'],
        reads: [...games(['current_impact'], ['nba']), ...stats(['player_stats_advanced'], ['nba'])], requires: ['bball-current-impact'], prs: [1149],
    },
    'bball-projected-box': {
        leagues: ['nba'], routes: ['/nba/projections'],
        reads: stats(['projected_box', 'projected_box_grades'], ['nba']), prs: [1092],
    },
    'bball-save-image': {
        leagues: BB, routes: ['/nba/teams/compare?ids=1610612751,1610612738&season=2026', '/mbb/teams/compare?ids=150,153&season=2026', '/nba/game/401909088'],
        reads: [], sources: ['the page it is on, redrawn in the browser'], prs: [1029, 1071],
    },
    'bball-career-arcs': {
        leagues: ['nba'], routes: ['/nba/players/compare?ids=2544&career=bpm&by=age', '/nba/players/compare?ids=201939,203999&career=rapm&by=age', '/nba/players/2544'],
        reads: [...stats(['player_stats_advanced'], ['nba']), ...games(['player_impact'], ['nba'])], sources: ['static/nba-age-norms.json, from our published season stats and ratings'],
        requires: ['bball-career-chart'], prs: [1314],
    },
    'bball-career-chart': {
        leagues: BB, routes: ['/nba/players/compare?ids=2544,201939&season=2026&career=pts&by=game', '/nba/players/compare?ids=1629008,1641730&season=2026&career=ts&by=age', '/mbb/players/compare?ids=4600663,4432180&season=2023&career=usg&by=season'],
        reads: [...stats(['player_stats_advanced', 'player_stats_base', 'player_shot_zones', 'player_game_logs'], PRO), ...games(['player_impact', 'current_impact'], PRO),
            ...stats(['team_game_logs'], ['nba']), ...stats(['shot_quality_game'], ['wnba']), ...stats(['player_season_box_rates', 'shot_season_players', 'player_value'], COLLEGE)], requires: ['bball-compare'], prs: [1031, 1074],
    },
    'bball-team-history': {
        leagues: BB, routes: ['/nba/teams/history?team=1610612738', '/mbb/teams/history?team=150&show=rank'],
        reads: stats(['team_season_rates', 'team_strength']), prs: [1031],
    },
    'bball-team-range': {
        leagues: BB, routes: ['/nba/teams/range?season=2026', '/mbb/teams/range?season=2026&stat=allowed'], reads: games(['schedule']), prs: [1033, 1063],
    },
    'bball-preseason': {
        leagues: COLLEGE, routes: ['/mbb/teams/preseason', '/wbb/teams/preseason?sort=moved'], reads: [...games(['preseason_outlook'], COLLEGE), ...stats(['team_strength'], COLLEGE)], prs: [1130],
    },
    'bball-betting-record': {
        leagues: BB, routes: ['/nba/teams/betting?season=2026', '/mbb/teams/betting?season=2026', '/wbb/teams/betting?season=2026'], reads: [...games(['schedule', 'game_lines']), ...stats(['coach_seasons'])], prs: [1033, 1034],
    },
    'bball-coach-staff': {
        leagues: PRO, routes: ['/nba/coaches/staff', '/nba/coaches/staff?coach=2166'], reads: stats(['coaches'], PRO), prs: [1033],
    },
    'bball-networks': {
        leagues: BB, routes: ['/nba/teams/networks?team=1610612760&season=2026', '/wnba/teams/networks?team=1611661319&season=2026', '/mbb/teams/networks?team=150&season=2026'],
        reads: [...games(['schedule', 'pbp']), ...stats(['shot_season_players']), ...games(['player_crosswalk'], PRO)], prs: [1286],
    },
    'bball-league-minutes': {
        leagues: ['nba'], routes: ['/nba/players/minutes', '/nba/players/minutes?team=1610612760&sort=change'], reads: stats(['projected_box'], ['nba']), prs: [1286],
    },
    'bball-garbage-free': {
        leagues: BB, routes: ['/nba/teams/garbage-time?season=2026', '/nba/team/1610612738?season=2026&garbage=out', '/mbb/teams/garbage-time?season=2026'],
        reads: stats(['situational_team', 'situational_player', 'situational_lineup']), prs: [1286],
    },
    'bball-season-wall': {
        leagues: BB, routes: ['/nba/teams/wall?season=2026', '/nba/teams/wall?team=1610612760&season=2026', '/wnba/teams/wall?season=2026'],
        reads: games(['schedule']), sources: ['static/nba-season-wall.json and static/wnba-season-wall.json, built from the public espn_nba_pbp and espn_wnba_pbp releases'], prs: [1316],
    },
    'bball-wall-group': {
        leagues: BB, routes: ['/nba/teams/wall?team=1610612760&season=2026&players=1628983,1631096'], requires: ['bball-season-wall'],
        reads: [...stats(['game_stints', 'game_lineups_used', 'team_strength']), ...stats(['shot_player_games', 'shot_season_players'], PRO), ...games(['schedule_crosswalk'], PRO), ...stats(['ncaa_player_box', 'ncaa_team_box'], COLLEGE)], prs: [1316],
    },
    'bball-rotation-minutes': {
        leagues: BB, routes: ['/nba/teams/rotation?team=1610612738&season=2026', '/mbb/teams/rotation?team=150&season=2026&games=10'],
        reads: [...stats(['game_stints']), ...stats(['shot_player_games', 'shot_season_players', 'player_bio'], PRO), ...games(['player_crosswalk'], PRO),
            ...stats(['ncaa_player_box', 'ncaa_player_crosswalk', 'rosters'], COLLEGE)], prs: [1033, 1063],
    },
    'bball-skills': {
        leagues: ['nba'], routes: ['/nba/players/skills?season=2026', '/nba/players/skills?season=2026&view=teams'], prs: [1034],
        reads: stats(['player_stats_base', 'player_tracking_catchshoot', 'player_tracking_pullupshot', 'player_tracking_drives', 'player_tracking_passing', 'player_tracking_possessions', 'player_tracking_defense', 'player_tracking_rebounding', 'hustle_player'], ['nba']),
    },
    'bball-skill-impact': {
        leagues: ['nba'], routes: ['/nba/players/skills?season=2026&view=impact'], reads: games(['player_impact'], ['nba']), requires: ['bball-skills', 'bball-impact'], prs: [1034],
    },
    'bball-odds-history': {
        leagues: BB, routes: ['/nba/team/1610612738', '/mbb/team/150'],
        reads: stats(['season_sims']), prs: [1031, 1063],
    },
    'bball-methods': {
        leagues: BB, routes: ['/nba/methods', '/wnba/methods', '/mbb/methods', '/wbb/methods'], reads: [], sources: ['our recorded model tests, written into utils/methods.ts'], prs: [1031, 1116],
    },
    'bball-lineup-bubbles': {
        leagues: BB, routes: ['/nba/team/1610612738?season=2026', '/mbb/team/150?season=2026'],
        reads: stats(['lineup_seasons']), requires: ['bball-lineups'], prs: [1031],
    },
    'bball-lineup-axes': {
        leagues: BB, routes: ['/nba/team/1610612738?season=2026&x=off_rtg&y=def_rtg', '/mbb/team/150?season=2026&x=rim_rate&y=off_rtg'],
        reads: stats(['lineup_seasons']), requires: ['bball-lineup-bubbles'], prs: [1314],
    },
    'bball-player-ranks': {
        leagues: PRO, routes: ['/nba/players/203999?season=2026', '/wnba/players/1628932?season=2026'], reads: stats(['player_stats_base'], PRO), prs: [1034],
    },
    'bball-college-ranks': {
        leagues: COLLEGE, routes: ['/mbb/players/5041935?season=2026', '/wbb/players/5239592?season=2026'], reads: games(['player_season_total_ranks'], COLLEGE), prs: [1185],
    },
    'bball-roster-moves': {
        leagues: COLLEGE, routes: ['/mbb/team/150?season=2027', '/wbb/team/41?season=2027'], reads: games(['roster_moves'], COLLEGE), prs: [1185],
    },
    'bball-most-needed': {
        leagues: ['mbb'], routes: ['/mbb/team/127?season=2027', '/mbb/team/251?season=2026'], reads: stats(['team_strength'], ['mbb']), prs: [1298],
        selector: '#most-needed tbody td:not(:empty)',
    },
    'bball-neutral-results': {
        leagues: ['mbb'], routes: ['/mbb/team/127?season=2027', '/mbb/team/251?season=2026'], reads: games(['schedule', 'game_team_rates'], ['mbb']), requires: ['bball-team-season'], prs: [1298],
        selector: '#neutral-court tbody td:not(:empty)',
    },
    'bball-lineup-sum': {
        leagues: PRO, routes: ['/nba/lineups/find?team=1610612738&season=2026', '/nba/team/1610612738?season=2026', '/nba/leaderboards?board=lineups&season=2026', '/wnba/leaderboards?board=lineups&season=2026'],
        reads: [...stats(['lineup_seasons', 'game_lineups_used'], PRO), ...games(['current_impact'], PRO)], requires: ['bball-current-impact', 'wnba-current-impact', 'bball-lineups', 'bball-lineup-finder', 'bball-leaderboards-v2'], prs: [1034, 1092, 1099],
    },
    'bball-series-history': {
        leagues: BB, routes: ['/nba/teams/compare?ids=1610612738,1610612752&season=2026', '/mbb/teams/compare?ids=150,153&season=2026'],
        reads: games(['schedule']), requires: ['bball-team-compare'], prs: [1031],
    },
    'bball-matchup-projection': {
        leagues: BB, routes: ['/nba/teams/compare?ids=1610612751,1610612738&season=2026', '/mbb/teams/compare?ids=150,153&season=2026'],
        reads: games(['rated_priors']), requires: ['bball-team-compare'], prs: [1022],
    },
    'bball-team-compare': {
        leagues: BB, routes: ['/nba/teams/compare?ids=1610612751,1610612738&season=2027', '/mbb/teams/compare?ids=150,153&season=2027'],
        reads: stats(['team_season_rates', 'team_strength']), prs: [501], evidence: [596],
    },
    'bball-compare': {
        leagues: BB, routes: ['/nba/players/compare?ids=1629008,1641730&season=2026', NBA_PLAYER],
        // ACC-2026-0380's position read: the pros' rosters, college's player_box (resources/nbaShots.ts retrievePlayerPosition)
        reads: [...stats(['rosters'], ['nba', 'wnba']), ...stats(['player_box'], ['mbb', 'wbb'])],
        sources: ['the player page\'s reads (bball-impact, bball-war, shooting, the player\'s shots and the league\'s squares)'], prs: [470], evidence: [596],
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
        reads: [...stats(['player_on_off', 'player_wowy']), ...stats(['player_bio'], PRO)], prs: [470, 902], evidence: [596],
    },
    'bball-lineup-shotchart': {
        leagues: BB, routes: ['/nba/team/1610612751?season=2027&p=1629008&s=on', '/wbb/team/36?season=2027', MBB_TEAM],
        reads: [...stats(['shot_lineups']), ...stats(['ncaa_player_crosswalk'], COLLEGE)], prs: [465, 1105], evidence: [596],
    },
    'bball-shot-views': {
        leagues: BB, routes: ['/nba/players/1629008?season=2026&shot_view=hexes', '/nba/team/1610612751?season=2026&shot_garbage=out', '/mbb/team/150?season=2026&shot_view=density', NBA_FINAL],
        reads: [...stats(['team_strength', 'shot_player_games']), ...stats(['possessions'], PRO)], prs: [1040, 1105],
    },
    'bball-rank-neighbors': {
        leagues: BB, routes: [NBA_TEAM, MBB_TEAM], reads: stats(['team_strength']), prs: [470], evidence: [596],
    },
    'bball-depth-ladder': {
        leagues: PRO, routes: [NBA_TEAM, '/wnba/team/1611661313?season=2026'], reads: stats(['roster_tiers', 'roster_tier_shape'], PRO), prs: [505], evidence: [596],
    },
    'bball-depth-ladder-college': {
        requires: ['bball-depth-ladder'],
        leagues: COLLEGE, // 2026: the 2027 WAR run covered 90 teams on 2026-12-05, not Duke, and the ladder hides with no tiers
        routes: ['/mbb/team/150?season=2026&tiers=d1'], reads: stats(['roster_tiers', 'roster_tier_shape'], COLLEGE), prs: [505], evidence: [596],
    },
    'bball-schedule-effect': {
        leagues: COLLEGE, routes: ['/mbb/team/150?season=2025#schedule-effect', '/wbb/team/2579?season=2025#schedule-effect'],
        reads: stats(['team_adjustment_ledger'], COLLEGE), releases: ['mbb_team_adjustment_ledger', 'wbb_team_adjustment_ledger'], prs: [948],
        samples: [
            { read: 'mbb/team_adjustment_ledger', season: 2025, filter: { team_id: 150 }, columns: ledgerColumns, metrics: ['adj_em'] },
            { read: 'wbb/team_adjustment_ledger', season: 2025, filter: { team_id: 2579 }, columns: ledgerColumns, metrics: ['adj_em'] },
        ],
        todo: 'Compare the rendered season splits with both 2025 Data API ledgers. Recheck 2027 coverage before dropping the release fallback.',
    },
    'bball-two-for-one': {
        leagues: PRO, routes: [
            '/nba/team/1610612751?season=2026#two-for-one', '/nba/game/401810492#plays',
            WNBA_TEAM + '#two-for-one', '/wnba/game/401856929#plays',
        ],
        selectors: {
            '/nba/team/1610612751?season=2026#two-for-one': '#two-for-one-table tbody tr',
            [WNBA_TEAM + '#two-for-one']: '#two-for-one-table tbody tr',
        },
        reads: [...stats(['possessions'], PRO), ...games(['schedule_crosswalk'], PRO)], gates: ['owner-decision'], prs: [868],
        todo: 'Compare Seattle rates against regular-season possessions. Three plays qualify in ESPN game 401856929 (WNBA 1022600040). Exclude the fourth-quarter attempt down 18.',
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
        reads: games(['player_play_styles'], ['wnba']), requires: ['bball-play-styles'], selector: '#play-styles [data-side]', prs: [829],
        samples: [{ read: 'wnba/player_play_styles', season: 2025, filter: { wnba_player_id: 1629481 }, metrics: ['min', 'cluster'] }],
    },
    // ACC-0375: the Nets' cap sheet; no Data API read, the private release asset only (resources/nbaCap.ts)
    'nba-team-cap-sheet': {
        leagues: ['nba'], routes: ['/nba/team/1610612751/cap'], reads: [],
        sources: ['GitHub release sportsdataverse/nba-cap-data nba_cap_sheets: gop_team_cap.json (private, read with NBA_CAP_DATA_TOKEN)'],
        prs: [831],
        todo: 'set the NBA_CAP_DATA_TOKEN Worker secret (a read-only fine-grained token on sportsdataverse/nba-cap-data) before the '
            + 'route renders; the sheet itself needs a Plus or admin viewer (owner D5), so confirm a populated grid with the entitled test customer',
    },
    // ACC-2026-0474: inside the cap sheet, so it needs that flag, its token and a Plus or admin viewer; the teaser carries the marker
    'nba-cap-value': {
        leagues: ['nba'], routes: ['/nba/team/1610612751/cap'],
        reads: [...stats(['player_war'], ['nba']), ...games(['player_crosswalk'], ['nba'])],
        requires: ['nba-team-cap-sheet'], prs: [1064],
        todo: "opens with 'nba-team-cap-sheet': confirm the Worth column beside the 2026-27 salaries with the entitled test customer",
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
    'bball-prediction-log': {
        leagues: BB, routes: ['/nba/predictions', '/mbb/predictions'], reads: games(['game_lines']), sources: ['KV: pred:v1: (the 30-minute pregame snapshot)'],
        requires: ['prediction-tracker'], prs: [1019],
    },
    'bball-conferences': {
        leagues: COLLEGE, routes: ['/mbb/conferences?season=2026', '/mbb/conferences?season=2026&conference=mbb:big-ten'],
        reads: [...stats(['team_strength', 'team_group_seasons', 'group_seasons'], COLLEGE), ...games(['schedule'], COLLEGE)], prs: [1022],
    },
    'bball-win-profile': {
        leagues: BB, routes: ['/nba/team/1610612750?season=2026', '/mbb/team/127?season=2026'], reads: games(['game_team_rates']), requires: ['bball-team-season'], prs: [1022],
    },
    'bball-team-resume': {
        leagues: COLLEGE, routes: ['/mbb/team/127?season=2026', '/wbb/team/41?season=2026'],
        reads: stats(['team_resume'], COLLEGE), prs: [1019],
        selector: '#resume tbody td:not(:empty)',
    },
    'bball-possession-breakdown': {
        leagues: BB, routes: ['/nba/team/1610612750?season=2010', '/wnba/team/1611661313?season=2005', '/mbb/team/127?season=2026', '/wbb/team/2579?season=2019'],
        reads: [...stats(['situational_team'])], prs: [1019, 1202],
        selector: '#possessions [data-rates="offense"] tbody td:not(:empty)',
    },

    // ---- basketball player page sections ----
    'bball-impact': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026],
        reads: [...games(['player_impact'], PRO), ...stats(['ncaa_rapm', 'player_value', 'ncaa_player_crosswalk'], COLLEGE)], prs: [470],
        selector: '#impact-table #impact-rapm td:not(:empty)',
        samples: [
            { read: 'nba/player_impact', season: 2027, filter: { player_id: 1629029, season_type: 'Regular Season' }, metrics: ['off_poss', 'def_poss', 'rapm'] },
            { read: 'nba/player_impact', season: 2026, filter: { player_id: 1629008, season_type: 'Regular Season' }, metrics: ['off_poss', 'def_poss', 'rapm'] },
        ],
        todo: 'Verify both college leagues have usable current-season RAPM, including player identity and possession counts.',
    },
    'bball-current-impact': {
        leagues: ['nba'], routes: [NBA_PLAYER], reads: games(['current_impact', 'player_impact'], ['nba']), prs: [470],
        selector: '#impact-current_impact[data-flag="bball-current-impact"] td:not(:empty)',
        todo: 'Recheck the Current impact row against the latest as_of for player 1629029 in 2027 after the next update.',
    },
    'bball-war': {
        leagues: BB, routes: [NBA_PLAYER, NBA_PLAYER_2026], reads: stats(['player_war', 'epv_player_seasons']), prs: [470], evidence: [596],
        selector: '#value-table #value-war td:first-of-type:not(:empty)',
        samples: [
            { read: 'nba_stats/player_war', season: 2027, filter: { player_id: 1629029 }, metrics: ['war', 'war_lo', 'war_hi'] },
            { read: 'nba_stats/player_war', season: 2026, filter: { player_id: 1629008 }, metrics: ['war', 'war_lo', 'war_hi'] },
        ],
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
        todo: 'Compare all six NBA panels against published values. Keep game reports and WNBA gated until their own routes are verified.',
    },
    'bball-gei': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['game_excitement']), sources: ['processor: game_excitement in the /<league>/<id>/process payload (a game not yet ingested)'],
        prs: [470, 1057],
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
    'bball-impact-factors': {
        leagues: PRO, routes: [NBA_PLAYER_2026, NBA_PLAYER], reads: [...stats(['player_factor_rapm'], PRO), ...games(['player_impact', 'current_impact'], PRO)], requires: ['bball-impact'], prs: [1022, 1079],
    },
    'bball-player-roles': {
        leagues: BB, routes: [NBA_PLAYER_2026, NBA_PLAYER], reads: [...games(['player_play_styles'], ['wnba']), ...stats(['player_play_styles'], ['nba', ...COLLEGE]), ...stats(['matchups', 'player_stats_advanced'], ['nba'])],
        prs: [1022],
    },
    'bball-similar-players': {
        leagues: PRO, routes: [NBA_PLAYER_2026, `${NBA_PLAYER_2026}&pool=all`], reads: stats(['player_stats_advanced', 'player_stats_base', 'player_shot_zones'], PRO), prs: [1022, 1074],
    },
    'bball-starred-players': {
        // College stars need ESPN-linked rows. The default college board lacks those IDs.
        // The list itself lives in the browser's localStorage.
        leagues: BB, routes: ['/nba/players', '/nba/players/1629008', '/mbb/leaderboards?season=2027&board=poe'], reads: [],
        sources: ["the viewer's own localStorage"], prs: [1019],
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
        viewer: 'plus', selector: '#season-search-count + .row table tbody tr td',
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
    'bball-live-lineups': {
        leagues: COLLEGE, routes: [MBB_FINAL], reads: [], sources: ["the substitutions in ESPN's play-by-play, through the processor"], requires: ['bball-latest-strip'], prs: [1225],
        selectors: { [MBB_FINAL]: 'body:not(:has([data-flag="bball-live-lineups"])) #players-panel' },
        gates: ['live-game-check'], todo: 'Open a live college game and check the ten on the floor against the broadcast. A final checks absence only.',
    },
    'bball-shot-filters': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL],
        reads: [...stats(['game_stints']), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO), ...stats(['ncaa_player_box'], COLLEGE),
            ...games(['ncaa_player_crosswalk'], COLLEGE)],
        prs: [470],
    },
    'bball-epv': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL],
        reads: [...stats(['epv_player_games', 'epv_team_games', 'epv_plays', 'shot_season_players']),
            ...games(['schedule_crosswalk'], PRO), ...stats(['player_box'], ['nba']), ...games(['player_crosswalk'], ['wnba']),
            ...stats(['ncaa_player_box', 'ncaa_player_crosswalk'], COLLEGE)],
        prs: [470, 1105],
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
        todo: 'Verify populated lines with the Pro test customer. Guest screenshots omit the paid panel.',
    },
    'bball-lines': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['game_lines', 'rated_priors']), prs: [470],
        todo: 'Verify populated lines with the Pro test customer. Guest screenshots omit the paid panel.',
    },
    'bball-pbp-controls': {
        leagues: BB, routes: [NBA_FINAL, `${MBB_FINAL}?order=desc`], reads: [], sources: ['the page\'s own plays'], prs: [470, 1105],
    },
    'bball-latest-strip': {
        leagues: BB, routes: [NBA_FINAL], reads: [], sources: ['the page\'s own plays; refetches the page every 30 s while live'], prs: [470],
        selectors: { [NBA_FINAL]: 'body:not(:has([data-flag="bball-latest-strip"])) #players-panel' },
        gates: ['live-game-check'], todo: 'Verify the live strip and refresh cadence during a live NBA game. A final checks absence only.',
    },
    'bball-broadcast-delay': {
        leagues: BB, routes: [NBA_FINAL], reads: [], sources: ["the viewer's own localStorage", 'the refetched page of the Latest strip'], prs: [1058],
        selectors: { [NBA_FINAL]: 'body:not(:has([data-flag="bball-broadcast-delay"])) #players-panel' },
        gates: ['live-game-check'], todo: 'Pick a delay during a live NBA game and check that a play shows that much later. A final checks absence only.',
    },
    'bball-timeout-habits': {
        leagues: ['nba'], routes: ['/nba/teams/timeouts?season=2026', '/nba/teams/timeouts?season=2026&view=coaches'], reads: [], sources: ['static/nba-timeout-habits-teams.json and -coaches.json, built from the public nba_timeout_habits release'], prs: [1138],
    },
    'bball-player-rank-table': {
        leagues: BB, routes: ['/nba/players/ranks?season=2026', '/mbb/players/ranks?season=2026'],
        reads: [...games(['player_season_ranks', 'player_career_box']), ...games(['player_crosswalk'], PRO), ...stats(['team_group_seasons', 'group_seasons'], COLLEGE)], prs: [1138],
    },
    'bball-box-splits': {
        // two finals with garbage time, so the select offers it beside the periods
        leagues: BB, routes: ['/nba/game/401909279?period=1', '/wbb/game/401919954?garbage=out'],
        reads: [...stats(['game_player_box_splits']), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO), ...games(['ncaa_player_crosswalk'], COLLEGE), ...stats(['ncaa_player_box'], COLLEGE)], prs: [1138],
    },
    'bball-minutes-box': {
        leagues: PRO, routes: ['/nba/game/401909279#minutes', '/wnba/game/401856890#minutes'],
        reads: [...stats(['game_stints', 'game_player_impact'], PRO), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO)], requires: ['bball-shift-chart'], prs: [1149],
    },
    'bball-game-stretch': {
        leagues: PRO, routes: ['/nba/game/401909279#minutes', '/wnba/game/401856890#minutes'],
        reads: [...stats(['game_stints', 'game_player_impact'], PRO), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO)], requires: ['bball-minutes-box', 'bball-shift-chart'], prs: [1316],
    },
    'bball-best-stretches': {
        leagues: ['nba'], routes: ['/nba/players/stretches', '/nba/players/stretches?seasons=2&decade=2000'], reads: [], sources: ['static/nba-best-stretches.json, built from the public nba_best_stretches release'], prs: [1141],
    },
    'bball-multi-year-impact': {
        leagues: ['nba'], routes: ['/nba/players/multi-year', '/nba/players/multi-year?window=all&sort=defense&active=1'], reads: [], sources: ['static/nba-multi-year.json, built from the public nba_stats_possessions release'], prs: [1287],
    },
    'bball-college-pros': {
        leagues: ['mbb'], routes: ['/mbb/pros', '/mbb/pros?school=96'], reads: [], sources: ['static/mbb-college-pros.json, built from the public nba_college_to_pro release'], prs: [1141],
    },
    'bball-shot-defense': {
        leagues: ['nba'], routes: ['/nba/players/shot-defense?season=2026', '/nba/players/shot-defense?season=2024&pos=C'], reads: [], sources: ['static/nba-shot-defense.json, built from the public nba_stats_shooting release'], prs: [1141],
    },
    // the page draws the same game from the stored copy as from the reads, so nothing on it marks the flag (no selector), and
    // a local build's R2 holds no copies, so only a production card measures these pages
    'bball-packs': {
        leagues: BB, routes: [NBA_FINAL, MBB_FINAL], reads: games(['schedule', 'pbp', 'team_box', 'player_box', 'play_wp', 'game_team_rates', 'game_player_rates', 'game_excitement']),
        sources: ['R2: PRO_BUCKET processed/bball/<league>/<id>.json.gz'], selector: null, prs: [1147],
    },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
