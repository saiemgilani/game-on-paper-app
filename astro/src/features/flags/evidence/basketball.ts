import { ledgerColumns } from '../../../utils/collegeLedger.mjs';
import type { FlagName } from '../registry';
import { BB, PRO, COLLEGE, stats, games, namespace, NBA_TEAM, MBB_TEAM, WNBA_TEAM, NBA_PLAYER, NBA_PLAYER_2026, WNBA_PLAYER, NBA_FINAL, NBA_FINAL_2, MBB_FINAL, NBA_PREGAME, MBB_PREGAME, BASKETBALL_SIGNOFF, CBB_INBOX_PR, type FlagEvidence } from './shared';

export const basketball = {
    // ---- the four basketball leagues (namespaces gated in middleware) ----

    // ---- basketball hub ----

    // ---- basketball season boards (own routes) ----
    'bball-bracketology-odds': {
        leagues: COLLEGE, routes: ['/mbb/bracketology', '/wbb/bracketology'],
        reads: stats(['season_sims'], COLLEGE), requires: ['bball-bracketology'], prs: [810],
        todo: 'the round columns fill from the first daily snapshot after the sdv-db deploy and are null from the first tournament game on; the section hides while they are null',
    },
    'bball-war-boards': {
        leagues: BB, routes: ['/nba/leaderboards?season=2027&board=value', '/mbb/leaderboards?season=2027&board=poe'],
        reads: stats(['player_war', 'shot_quality_season', 'shot_season_players']), requires: ['bball-leaderboards-v2'], prs: [470],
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
    'bball-playoff-scorers': {
        leagues: ['nba'], routes: ['/nba/series/scorers?season=2026', '/nba/series/scorers?view=windows&season=2026'],
        reads: [...games(['playoff_series_players', 'player_crosswalk'], ['nba']), ...stats(['team_season_rates'], ['nba'])], prs: [1048],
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
    'bball-skill-impact': {
        leagues: ['nba'], routes: ['/nba/players/skills?season=2026&view=impact'], reads: games(['player_impact'], ['nba']), requires: ['bball-skills', 'bball-impact'], prs: [1034],
    },
    'bball-lineup-bubbles': {
        leagues: BB, routes: ['/nba/team/1610612738?season=2026', '/mbb/team/150?season=2026'],
        reads: stats(['lineup_seasons']), requires: ['bball-lineups'], prs: [1031],
    },
    'bball-lineup-axes': {
        leagues: BB, routes: ['/nba/team/1610612738?season=2026&x=off_rtg&y=def_rtg', '/mbb/team/150?season=2026&x=rim_rate&y=off_rtg'],
        reads: stats(['lineup_seasons']), requires: ['bball-lineup-bubbles'], prs: [1314],
    },
    'bball-lineup-sum': {
        leagues: PRO, routes: ['/nba/lineups/find?team=1610612738&season=2026', '/nba/team/1610612738?season=2026', '/nba/leaderboards?board=lineups&season=2026', '/wnba/leaderboards?board=lineups&season=2026'],
        reads: [...stats(['lineup_seasons', 'game_lineups_used'], PRO), ...games(['current_impact'], PRO)], requires: ['bball-current-impact', 'wnba-current-impact', 'bball-lineups', 'bball-lineup-finder', 'bball-leaderboards-v2'], prs: [1034, 1092, 1099],
    },
    'bball-matchup-projection': {
        leagues: BB, routes: ['/nba/teams/compare?ids=1610612751,1610612738&season=2026', '/mbb/teams/compare?ids=150,153&season=2026'],
        reads: games(['rated_priors']), requires: ['bball-team-compare'], prs: [1022],
    },

    // ---- basketball team page sections ----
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
    'bball-depth-ladder-college': {
        requires: ['bball-depth-ladder'],
        leagues: COLLEGE, // 2026: the 2027 WAR run covered 90 teams on 2026-12-05, not Duke, and the ladder hides with no tiers
        routes: ['/mbb/team/150?season=2026&tiers=d1'], reads: stats(['roster_tiers', 'roster_tier_shape'], COLLEGE), prs: [505], evidence: [596],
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
    'bball-win-profile': {
        leagues: BB, routes: ['/nba/team/1610612750?season=2026', '/mbb/team/127?season=2026'], reads: games(['game_team_rates']), requires: ['bball-team-season'], prs: [1022],
    },

    // ---- basketball player page sections ----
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
    'bball-my-teams': {
        // the bar reads nothing on the server; the browser syncs a Plus viewer's list with /plus/api/teams (SESSION KV)
        leagues: BB, routes: ['/nba/scoreboard', '/mbb/scoreboard'], reads: [], requires: ['gop-plus'],
        sources: ['ESPN scoreboard', 'SESSION KV plus:teams:<email>:<league> (Plus viewers)'], prs: [799],
        todo: 'the bar needs a day with games; an empty day renders none',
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
    'bball-game-stretch': {
        leagues: PRO, routes: ['/nba/game/401909279#minutes', '/wnba/game/401856890#minutes'],
        reads: [...stats(['game_stints', 'game_player_impact'], PRO), ...games(['schedule_crosswalk', 'player_crosswalk'], PRO)], requires: ['bball-minutes-box', 'bball-shift-chart'], prs: [1316],
    },
    'bball-multi-year-impact': {
        leagues: ['nba'], routes: ['/nba/players/multi-year', '/nba/players/multi-year?window=all&sort=defense&active=1'], reads: [], sources: ['static/nba-multi-year.json, built from the public nba_stats_possessions release'], prs: [1287],
    },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
