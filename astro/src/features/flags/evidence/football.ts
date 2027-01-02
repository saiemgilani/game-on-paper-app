import type { FlagName } from '../registry';
import { NFL_PROP_COLUMNS } from '../../../resources/sdv/footballChecks';
import { breakdownColumns } from '../../../utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS } from '../../../utils/specialTeamsColumns';
import { LEAGUES } from '../../../utils/league';
import { BB, COLLEGE, games, FINDER_PROBE, FINDER_COACH_PROBE, NBA_FINAL, CFB_FINAL, GOP_INBOX_PR, type FlagEvidence } from './shared';

// The historical replay includes two score-incomplete stories and a full overtime game.
const storySample = (season: number, game_id: number, storyPeriods: number) => ({
    read: 'cfb/game_story_summary', season, filter: { game_id }, storyPeriods, metrics: ['n_periods'],
    columns: ['season', 'game_id', 'n_periods', 'periods_agree', 'pbp_partial'],
});

export const football = {
    'scoreboard-pins': {
        leagues: ['cfb', 'nfl'], routes: ['/year/2025/type/2/week/1', '/nfl/year/2025/type/2/week/13'], reads: [], requires: ['scoreboard-compact'],
        selector: '[data-flag="scoreboard-pins"][data-ready="true"] summary',
        sources: ['Rendered scoreboard games and browser-local pins'], gates: ['owner-decision'], prs: [1011],
        todo: 'Verify pin, refresh and clear in both leagues without changing Live first order. Check disabled storage.',
    },
    'team-epa-timeline': {
        leagues: ['cfb', 'nfl'],
        routes: ['/charts/team-epa?team=333&from=2025-08-01&to=2026-01-31', '/nfl/charts/team-epa?team=12&from=2025-08-01&to=2026-02-28'],
        reads: ['cfb/schedule', 'cfb/adv_team', 'nfl/espn_schedule', 'nfl/adv_team'],
        selector: '[data-flag="team-epa-timeline"] tbody tr', gates: ['owner-decision'], prs: [931],
        todo: 'Compare game and running totals on a full season, a postseason week and a range crossing two seasons.',
    },
    // every league's finder ('bball-game-finder' until ACC-2026-0355); a Plus page while 'gop-plus' is on, so on /preview the
    // job lands on the Plus card unless it holds an entitlement (scripts/lib/flag-evidence-checks.mjs entitlementGated)
    'game-finder': {
        leagues: ['cfb', 'nfl', ...BB],
        // The unfiltered page only renders a form. Count games in a completed season.
        routes: ['/games/find?pass_yds=400&from=2025&to=2025', '/nfl/games/find?pass_yds=400&from=2025&to=2025',
            '/nba/games/find?pts=50&from=2025&to=2025', '/mbb/games/find?unit=coach&pts=100&from=2025&to=2025'],
        viewer: 'plus', selector: '#game-finder-table tbody tr[data-game-id]',
        reads: [...(['cfb', 'nfl'] as const).map((l) => `${LEAGUES[l].sdvSchema}/game_finder`), ...games(['game_finder'])]
            .flatMap((r) => [`${r}?${FINDER_PROBE}`, `${r}?${FINDER_COACH_PROBE}`]),
        prs: [507, 746, 994, 1074], evidence: [746],
    },

    // both are Plus pages while 'gop-plus' is on (see 'game-finder' above). The rows come through POST /v1/graphql, which the job
    // cannot grade; the tables behind it can be
    'season-finder-v2': {
        leagues: ['cfb', 'nfl'], requires: ['stat-search'],
        routes: ['/search/seasons?stat1=pass_yards&val1=4000&stat2=pass_int&op2=max&val2=8', '/nfl/search/seasons?stat1=rec_yards&val1=1000&pos=TE'],
        reads: ['cfb/player_seasons_wide', 'nfl/player_seasons_wide'], sources: ['Data API GraphQL playerSeasons (POST /v1/graphql)'],
        viewer: 'plus', selector: '#season-finder-table:has(tbody tr td)',
        prs: [993], todo: 'the owner decides when it replaces Season Search',
    },
    'team-season-finder': {
        leagues: ['cfb', 'nfl'],
        routes: ['/search/team-seasons?stat1=off_epa_play&val1=0.15&stat2=def_epa_play&op2=max&val2=0', '/nfl/search/team-seasons?stat1=off_success&val1=48'],
        reads: ['cfb/team_summaries', 'nfl/team_summaries'], sources: ['Data API GraphQL teamSeasons (POST /v1/graphql)'],
        // Both queries have known matches. A form or an empty table alone cannot establish access.
        viewer: 'plus', selector: '#season-finder-table:has(tbody tr td)',
        prs: [993], gates: ['owner-decision'],
    },
    'season-finder-ask': {
        leagues: ['cfb', 'nfl'], requires: ['stat-search', 'season-finder-v2', 'team-season-finder'],
        routes: ['/search/seasons?ask=quarterbacks+with+4000+yards+since+2015', '/nfl/search/team-seasons?ask=best+defenses+since+2015'],
        reads: ['cfb/player_seasons_wide', 'nfl/team_summaries'], sources: ['Data API GraphQL playerSeasons and teamSeasons (POST /v1/graphql)'],
        viewer: 'plus', selector: '[data-flag="season-finder-ask"] ~ .table-responsive #season-finder-table tbody tr td',
        prs: [1004], todo: 'the owner decides when it goes public; written answers above the table are a later step',
    },
    'season-finder-answers': {
        leagues: ['cfb', 'nfl'], requires: ['stat-search', 'season-finder-v2', 'team-season-finder', 'season-finder-ask'],
        routes: ['/search/seasons?ask=running+backs+with+2000+yards+since+2014', '/nfl/search/team-seasons?ask=best+offenses+since+2015'], viewer: 'plus', selector: '#season-finder-answer',
        reads: ['cfb/player_seasons_wide', 'nfl/team_summaries'], sources: ['Data API GraphQL playerSeasons and teamSeasons (POST /v1/graphql)'],
        prs: [1005], todo: 'the owner decides when it goes public, with the question box',
    },
    // admins only while it is tested, so the evidence job (never an admin) sees the finder without the button
    'season-finder-ai-read': {
        leagues: ['cfb', 'nfl'], requires: ['stat-search', 'season-finder-v2', 'team-season-finder', 'season-finder-ask'],
        routes: ['/search/seasons?ask=lefty+quarterbacks+with+4000+yards'], viewer: 'plus', selector: '#season-finder-ask:has(#season-finder-ask-ignored) ~ .table-responsive #season-finder-table tbody tr td',
        reads: ['cfb/player_seasons_wide'], sources: ['Claude API (POST /api/season-read)'],
        prs: [1005, 1060], gates: ['owner-decision'], todo: 'the owner decides on subscribers; before that, turn on the shared spend count (SEASON_READER_COUNTER, docs/secrets.md: KV can miss calls made at once)',
    },
    'game-story-partial': {
        leagues: ['cfb'], routes: ['/game/302450005', '/game/272580024', '/game/401628333'], requires: ['game-story'],
        reads: ['cfb/game_story_summary'],
        samples: [storySample(2010, 302450005, 3), storySample(2007, 272580024, 2), storySample(2024, 401628333, 5)],
        selectors: { '/game/401628333': 'body:not(:has([data-story-partial])) [data-flag="game-story"]' },
        sources: ['sdv-db cfb.game_story_summary.pbp_partial (else the football fallback in utils/gameStory storyView)'],
        selector: '[data-story-partial]', prs: [858],
        todo: 'no partial story is in sdv-db until the CFB game-story rebuild of 2007-13 and 2024 (42 games), which rides the CFB reprocess; then re-capture the Data API snapshot so pbp_partial is served',
    },
    'game-story-no-repeats': {
        leagues: ['nfl'], routes: ['/nfl/game/401873079', '/nfl/game/401772921'], requires: ['game-story'],
        reads: ['nfl/game_story_edges'], selector: '#game-story-panel', prs: [1057], gates: ['owner-decision'],
    },
    // ACC-2026-0367: the NFL game page's props panel, Pro's like the basketball market panels above (features.ts NFL_PRO_FLAGS)
    'nfl-props': {
        leagues: ['nfl'], routes: ['/nfl/game/401873094'], reads: ['nfl/player_props'], prs: [822],
        samples: [
            { read: 'nfl/player_props', season: 2026, filter: { game_id: 401873094 }, columns: NFL_PROP_COLUMNS, metrics: ['line', 'athlete_id'] },
        ],
        todo: 'Check the Pro viewer sees the same game and lines. A missing table blocks promotion.',
    },

    // ---- football and shared ----
    'usage-leaderboard': {
        // this season: a reader without Plus (the job's) is redirected from any other season to it (utils/plus.ts plusTeaserDefault)
        leagues: ['cfb', 'nfl'], routes: ['/year/2026/players/usage', '/nfl/year/2026/players/usage'],
        // the college board also needs the season's FBS list (team_summaries): no list, no board
        reads: ['cfb/usage_players', 'cfb/team_summaries', 'nfl/usage_players'],
        gates: ['owner-decision'], prs: [813],
        todo: 'Require NFL usage parity with regular-season and postseason game credits after the producer rebuild and ingestion (NM-0572). Check both the board and player tiles.',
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
        todo: 'before promotion: open a past season (2020-2025) from the season select and compare its seeds with the league\'s',
    },
    'football-best-games': {
        leagues: ['cfb', 'nfl'], routes: ['/best-games', '/nfl/best-games', '/game/401760426', '/nfl/game/401772834'],
        reads: ['cfb/game_excitement', 'cfb/schedule', 'nfl/game_excitement', 'nfl/espn_schedule'], gates: ['owner-decision'], prs: [814, 1039],
    },
    'form': {
        leagues: ['cfb', 'nfl'], // the default view only: a reader without Plus (the job's) is redirected from any other to it (utils/plus.ts plusTeaserDefault)
        routes: ['/year/2026/form', '/nfl/year/2026/form'],
        reads: ['cfb/rolling_windows', 'cfb/team_summaries', 'nfl/rolling_windows', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [865],
    },
    'rankings-analytics': {
        // a past week's free poll table, then the Plus views: while 'gop-plus' and 'plus-teasers' are in preview, a preview
        // viewer without Plus (the job) gets the teasers
        leagues: ['cfb', 'nfl'], routes: ['/rankings?poll=ap&season=2025&week=final', '/rankings?view=movement&poll=ap&season=2026', '/rankings?view=gop&poll=cfp&season=2026', '/nfl/rankings'],
        reads: ['cfb/poll_analytics', 'cfb/poll_week_summary', 'cfb/ratings_weekly', 'nfl/ratings_weekly'], gates: ['owner-decision'], prs: [870],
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
    'nfl-target-depth': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/team/12', '/nfl/year/2026/team/26', '/nfl/year/2006/team/12'], reads: ['nfl/pbp?season={season}', 'nfl/espn_pbp?season={season}'],
        gates: ['owner-decision'], prs: [988],
        selector: '[data-flag="nfl-target-depth"]',
        todo: 'Check the aDOT column on the live page for a finished season and for 2026 after a game day, when nflverse can be behind ESPN.',
    },
    'nfl-team-tendencies': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/team/12', '/nfl/year/2026/team/26', '/nfl/year/2006/team/12'], reads: ['nfl/pbp?season={season}', 'nfl/ftn_charting?season={season}'],
        gates: ['owner-decision'], prs: [1078],
        selector: '[data-flag="nfl-team-tendencies"]',
        todo: 'Check the 2026 table after a game day, when FTN has not charted the last game yet, and one Rams season (LA also matches the Chargers in the charting read).',
    },
    'nfl-team-breakdowns': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/team/12', '/nfl/year/2026/team/26', '/nfl/year/1999/team/12'], reads: ['nfl/adjusted_breakdowns'],
        gates: ['owner-decision'], prs: [906],
        samples: [
            { read: 'nfl/adjusted_breakdowns', season: 2025, filter: { team_id: 12 }, columns: breakdownColumns('nfl'), metrics: ['epa_all_off_shrunk', 'epa_all_def_shrunk'] },
            { read: 'nfl/adjusted_breakdowns', season: 2026, filter: { team_id: 26 }, columns: breakdownColumns('nfl'), metrics: ['epa_all_off_shrunk', 'epa_all_def_shrunk'] },
            { read: 'nfl/adjusted_breakdowns', season: 1999, filter: { team_id: 12 }, columns: breakdownColumns('nfl'), metrics: ['epa_all_off_shrunk', 'epa_all_def_shrunk'] },
        ],
        todo: 'Verify the historical load, API schema and both sides of the breakdown before promotion.',
    },
    'nfl-special-teams-phase': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/team/12', '/nfl/year/2026/team/26', '/nfl/year/1999/team/12'], reads: ['nfl/special_teams_phase'],
        gates: ['owner-decision'], prs: [906],
        samples: [
            { read: 'nfl/special_teams_phase', season: 2025, filter: { team_id: 12 }, columns: SPECIAL_TEAMS_COLUMNS, metrics: ['st_epa_per_game'] },
            { read: 'nfl/special_teams_phase', season: 2026, filter: { team_id: 26 }, columns: SPECIAL_TEAMS_COLUMNS, metrics: ['st_epa_per_game'] },
            { read: 'nfl/special_teams_phase', season: 1999, filter: { team_id: 12 }, columns: SPECIAL_TEAMS_COLUMNS, metrics: ['st_epa_per_game'] },
        ],
        todo: 'Verify the historical load, API schema and special teams phase panel before promotion.',
    },
    'defender-play-credits': {
        // the 2016 game has no ESPN defensive box: its Defense section is the play-by-play's
        leagues: ['cfb', 'nfl'], routes: ['/nfl/game/401873094', '/game/400869270', '/nfl/game/401671789'], reads: [],
        sources: ['processor: GET /{league}/{id}/process (advBoxScore.defensive_players)'],
        gates: ['owner-decision'], prs: [906],
    },
    'player-pass-direction': {
        leagues: ['cfb', 'nfl'], routes: ['/players/5141629?season=2026', '/nfl/players/3139477?season=2025'],
        reads: ['cfb/pbp?season={season}', 'nfl/espn_pbp?season={season}'], gates: ['owner-decision'], prs: [811],
    },
    'nfl-player-war': {
        // Patrick Mahomes (QB) and Davante Adams (WR) season views
        leagues: ['nfl'], routes: ['/nfl/players/3139477?season=2025', '/nfl/players/16800?season=2024'],
        reads: ['nfl/player_war'], requires: ['gop-plus'], gates: ['owner-decision'], prs: [854, 1285],
        // the preview surface reads the page as a reader without Plus: the Plus card, which shows only for a rated player
        selector: '[data-flag="nfl-player-war"] :is(#player-value-war td:first-of-type:not(:empty), #player-value-plus)',
        // The pages take ESPN IDs. The Data API uses the players' GSIS IDs.
        samples: [
            { read: 'nfl/player_war', season: 2025, filter: { player_id: '00-0033873' }, metrics: ['war', 'war_lower', 'war_upper'] },
            { read: 'nfl/player_war', season: 2024, filter: { player_id: '00-0031381' }, metrics: ['war', 'war_lower', 'war_upper'] },
        ],
        todo: "A Plus section (owner 2026-12-31): promote with or after 'gop-plus', never before, then run purge-game-cache with tags=player. First compare the totals and intervals shown to a Plus reader for Mahomes and Adams against their GSIS rows.",
    },
    'cfb-player-war': {
        // Jaron-Keawe Sagapolutele (QB, 2025) and Jeremiah Smith (WR, 2026: air yards and yards after catch apart)
        leagues: ['cfb'], routes: ['/players/5164313?season=2025', '/players/5079720?season=2026'],
        reads: ['cfb/player_war'], requires: ['gop-plus'], gates: ['owner-decision'], prs: [921],
        // the preview surface reads the page as a reader without Plus: the Plus card, which shows only for a rated player
        selector: '[data-flag="cfb-player-war"] :is(#player-value-war td:first-of-type:not(:empty), #player-value-plus)',
        samples: [
            { read: 'cfb/player_war', season: 2025, filter: { player_id: 5164313 }, metrics: ['pass_war', 'war'] },
            { read: 'cfb/player_war', season: 2026, filter: { player_id: 5079720 }, metrics: ['pass_war', 'war'] },
        ],
        todo: "A Plus section (owner 2026-12-22, \"Make it a Plus feature\"): promote with or after 'gop-plus', never before. After the flip, run purge-game-cache with tags=player (cached player pages have no Value block for up to seven hours otherwise), then check a rated player's page as an anonymous reader (the Value header and the Plus card, no number) and as a Plus reader (his WAR). Both sample players matched the API's rows on the live preview on 2026-12-22.",
    },
    'player-profile-tiles': {
        // the rushing half reads the season rushing row the page already loads (players/<id>/seasons); this adds usage_players
        leagues: ['cfb', 'nfl'], routes: ['/players/5197065?season=2025', '/nfl/players/3117251?season=2025'],
        reads: ['cfb/usage_players', 'nfl/usage_players'], gates: ['owner-decision'], prs: [855],
        todo: 'Require NFL usage parity with regular-season and postseason game credits after the producer rebuild and ingestion (NM-0572). Check both the board and player tiles.',
    },
    'nfl-disagreed-results': {
        leagues: ['nfl'], routes: ['/nfl/year/2025/type/2/week/10', '/nfl/year/2024/type/3/week/3', '/nfl/year/2024/type/3/week/1'], reads: ['nfl/paper_index_games'],
        // In week 3 Buffalo lost with 62.91%. In week 1 every loser was below 60%.
        selectors: {
            '/nfl/year/2024/type/3/week/3': '[data-flag="nfl-disagreed-results"] [data-disagreed-game="401671887"]',
            '/nfl/year/2024/type/3/week/1': 'body:not(:has([data-flag="nfl-disagreed-results"])) a[href$="/nfl/game/401671878"]',
        },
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
    'cfb-plus-fourth-downs': {
        // a /plus page: the evidence job loads it signed in as the test customer (scripts/lib/journey.mjs, the JOURNEY_KEY secret)
        leagues: ['cfb'], routes: ['/plus/fourth-downs?season=2025'], reads: ['cfb/team_tendencies', 'cfb/team_summaries'],
        requires: ['gop-plus'], gates: ['owner-decision'], prs: [758],
        todo: "a /plus page: not measured until the JOURNEY_KEY secret gives the evidence job the test customer's Plus session; promoting it opens nothing until 'gop-plus' is on",
    },
    'prediction-expected-wins': {
        leagues: ['cfb', 'nfl', ...BB], routes: ['/predictions', '/nfl/predictions', '/mbb/predictions'],
        reads: [], sources: ['KV: pred:v1: (the 30-minute pregame snapshot)'], requires: ['prediction-tracker'], gates: ['owner-decision'], prs: [1311],
    },
    'prediction-tracker': {
        // The dependent bball-prediction-log already measures /nba/predictions.
        leagues: ['cfb', 'nfl', ...BB], routes: ['/predictions', '/nfl/predictions', '/mbb/predictions', '/wbb/predictions'],
        reads: ['cfb/team_summaries', 'nfl/team_summaries', ...games(['rated_priors']), ...games(['schedule', 'team_group_seasons', 'group_seasons'], COLLEGE)],
        sources: ['KV: pred:v1: (the 30-minute pregame snapshot)'],
        gates: ['enough-settled-games'], prs: [542, 1096],
    },
    'source-switch': {
        leagues: ['cfb', 'nfl', ...BB], routes: [CFB_FINAL, NBA_FINAL], reads: [],
        sources: ['processor: GET /{league}/{id}/sources and ?source='], selector: null,
        gates: ['alternate-adapter-check'], prs: [312],
        todo: 'admin-only control: a preview viewer sees nothing, so the live check has no root to find',
    },
    'deserved-wins-sort': {
        leagues: ['cfb'], routes: ['/year/2025/teams/deserved-wins?sort=deserved_wins', '/year/2025/teams/deserved-wins?sort=paper_index_wins'],
        reads: [], sources: ["the board's own cfb/team_summaries rows (no new read)"],
        prs: [GOP_INBOX_PR],
    },
    'chart-presets': { leagues: ['cfb', 'nfl'], routes: ['/charts/builder', '/nfl/charts/builder'], reads: ['cfb/team_summaries', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [1039] },
    'chart-builder-players': {
        // back to preview 2026-12-13 until Plus launches; promoting it with 'gop-plus' on puts player charts behind the Plus card
        leagues: ['cfb', 'nfl'], routes: ['/charts/builder?entity=player&category=passing&season=2026', '/nfl/charts/builder?entity=player&category=passing'],
        reads: ['cfb/passing', 'cfb/rushing', 'cfb/receiving', 'nfl/passing', 'nfl/rushing', 'nfl/receiving'],
        viewer: 'plus', selector: '#builder-entity', gates: ['owner-decision'], prs: [567, 836],
    },
    'game-drive-filters': {
        leagues: ['cfb', 'nfl'], routes: ['/game/401869533', '/nfl/game/401873108'], reads: [],
        sources: ["the game page's own payload (its drives and plays)"],
        prs: [GOP_INBOX_PR],
    },
    'game-span-filter': {
        leagues: ['cfb', 'nfl'], routes: ['/game/401856682?span=q3', '/nfl/game/401873079?span=h2'], reads: [],
        sources: ["the game page's own payload (its plays, drives and advBoxScoreSpans)"],
        prs: [1057], gates: ['owner-decision'],
    },
    'decision-in-team-stats': {
        leagues: ['cfb', 'nfl'], routes: ['/game/401869546', '/nfl/game/401873108'], reads: [],
        sources: ["the game page's own payload (the plays' Fourth Down Bot cards)"],
        prs: [GOP_INBOX_PR],
    },
    'game-swipe-tabs': {
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL, '/nfl/game/401873094'], reads: [],
        sources: ["the game page's own payload (no new read: a gesture over the phone layout's tabs)"],
        requires: ['game-phone-layout'], gates: ['owner-decision'], prs: [1060],
    },
    'cfb-ratings-shelf': {
        leagues: ['cfb'], routes: ['/year/2025/team/333', '/year/2025/team/2390'], reads: ['cfb/ratings', 'cfb/ratings_weekly', 'cfb/team_summaries'],
        prs: [855, 1148],
        todo: 'SRS and Elo rows wait on a source the stack publishes itself (no table serves an SRS; the schedule Elo is not ours)',
    },
    'team-leaders': {
        leagues: ['cfb', 'nfl'], routes: [
            '/leaders/teams', '/leaders/teams?view=programs&sort=EPAplay_def',
            '/leaders/teams?season=2025&sort=play_stuffed_off_rush', '/nfl/leaders/teams?season=2025&sort=play_stuffed_off_rush',
        ],
        reads: ['cfb/team_summaries', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [960, 1186],
        todo: 'Review the proposed 162 free and 25 Plus season metrics in both leagues. Verify overall Havoc and rush stuff rate stay free, with blocking columns, all-time and averages in Plus.',
    },
    'special-teams-board': {
        leagues: ['cfb', 'nfl'], routes: ['/year/2025/teams/special-teams', '/nfl/year/2025/teams/special-teams', '/year/2025/teams/special-teams?sort=punt_epa_edge'],
        reads: ['cfb/special_teams_phase', 'nfl/special_teams_phase', 'cfb/team_summaries', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [1058],
    },
    'special-teams-leaders': {
        leagues: ['cfb', 'nfl'], routes: ['/leaders/special-teams', '/leaders/special-teams?view=punting&season=2025', '/leaders/special-teams?view=kick-returns', '/nfl/leaders/special-teams'],
        reads: ['cfb/usage_st_kickers', 'cfb/usage_st_punters', 'cfb/usage_st_returners', 'nfl/usage_st_kickers', 'nfl/usage_st_punters', 'nfl/usage_st_returners'], gates: ['owner-decision'], prs: [960],
        todo: 'about half of the 2023 college returns are missing from usage_st_returners (the page says so); a producer fix and reload needs the owner',
    },
    'coach-all-time': {
        leagues: ['cfb', 'nfl'], routes: ['/coaches/efficiency?view=seasons', '/coaches/splits', '/year/2025/coaches/splits', '/nfl/coaches/fourth-downs?view=seasons'],
        reads: ['cfb/coach_tendencies', 'nfl/coach_tendencies', 'cfb/coach_careers', 'nfl/coach_careers'], gates: ['owner-decision'], prs: [960],
        todo: 'the renamed-school fix is live (85 of 87 college team-seasons); seven others are not in the source (Idaho 2007-2012, Florida A&M 2004). A season no coach led for 80% of its games has none by design, UConn 2013 and Florida International 2016 (4 of 12 games) among them',
    },
    'cfb-portal-unlisted': {
        leagues: ['cfb'], routes: ['/portal?season=2024', '/portal?season=2026'],
        // Request only the season for freshness. The page checks the remaining public projection.
        reads: ['cfb/portal_entries?source=247&in_latest=true&select=season&order=-season'],
        gates: ['owner-decision'], prs: [1027],
    },
    'cfb-roster-board': {
        leagues: ['cfb'], routes: ['/rosters', '/rosters?season=2025&sort=transfersIn', '/rosters?season=2010'],
        reads: ['cfb/team_talent', 'cfb/returning_production', 'cfb/team_portal'], gates: ['owner-decision'], prs: [1020],
        todo: "cfb.team_talent has no row for Hawai'i in any season (its cells are blank); a producer name fix and reload needs the owner",
    },
    'team-compare': {
        leagues: ['cfb', 'nfl'], routes: ['/teams/compare?team=61&season=2025&team=194&season=2025&team=333&season=2020', '/nfl/teams/compare?team=12&season=2024&team=21&season=2024'],
        reads: ['cfb/team_summaries', 'nfl/team_summaries', 'cfb/schedule', 'nfl/espn_schedule', 'cfb/team_talent', 'cfb/returning_production', 'cfb/team_portal'],
        gates: ['owner-decision'], prs: [1020],
    },
    'team-series': {
        leagues: ['cfb', 'nfl'], routes: ['/series?team=61&vs=57', '/nfl/series?team=9&vs=3'],
        reads: ['cfb/schedule', 'nfl/espn_schedule'], gates: ['owner-decision'], prs: [1020],
    },
    'cfb-depth-chart': {
        leagues: ['cfb'], routes: ['/team/61/roster', '/team/62/roster?season=2025', '/team/2390/roster?season=2014'],
        reads: ['cfb/rosters', 'cfb/game_rosters', 'cfb/usage_players', 'cfb/passing', 'cfb/usage_tackles', 'cfb/usage_st_kickers', 'cfb/usage_st_punters', 'cfb/schedule'],
        sources: ['The conferences’ public availability reports (resources/availability.ts)'], gates: ['owner-decision'], prs: [1020, 1036],
    },
    'team-history': {
        leagues: ['cfb', 'nfl'], routes: ['/team/61/history', '/nfl/team/12/history'],
        reads: ['cfb/schedule', 'nfl/espn_schedule'], gates: ['owner-decision'], prs: [1020],
    },
    'cfb-player-careers': { leagues: ['cfb'], routes: ['/players/4426338'], reads: ['cfb/usage_players', 'nfl/players'], gates: ['owner-decision'], prs: [1032] },
    'cfb-similar-seasons': { leagues: ['cfb'], routes: ['/players/4426338?season=2023'], reads: ['cfb/usage_players', 'cfb/passing'], gates: ['owner-decision'], prs: [1032] },
    'cfb-running-value': { leagues: ['cfb'], routes: ['/players/4426338?season=2023'], reads: [], sources: ['static: the player page’s own game log'], gates: ['owner-decision'], prs: [1032] },
    'cfb-player-scores': { leagues: ['cfb'], routes: ['/players/4426338?season=2023'], reads: ['cfb/passing', 'cfb/usage_players'], gates: ['owner-decision'], prs: [1032] },
    'cfb-player-schedule-adjustment': { leagues: ['cfb'], routes: ['/players/4426338?season=2023', '/players/4890973?season=2024', '/players/5079720?season=2025'], reads: ['cfb/adv_passing', 'cfb/adv_rushing', 'cfb/adv_receiving', 'cfb/adjusted_breakdowns'], gates: ['owner-decision'], prs: [1148] },
    'cfb-player-lists': {
        leagues: ['cfb'], routes: ['/players/positions/qb', '/players/positions/lb?season=2025&conference=SEC', '/players/positions/wr?season=2023', '/players/positions/k'],
        reads: ['cfb/passing', 'cfb/usage_players', 'cfb/usage_tackles', 'cfb/usage_st_kickers', 'cfb/usage_st_punters', 'cfb/rosters'], gates: ['owner-decision'], prs: [1032],
    },
    'cfb-position-rooms': {
        leagues: ['cfb'], routes: ['/rooms', '/rooms?season=2025&room=qb', '/rooms?season=2025&view=starters'],
        reads: ['cfb/team_summaries', 'cfb/passing', 'cfb/usage_players', 'cfb/usage_st_kickers', 'cfb/usage_st_punters'], gates: ['owner-decision'], prs: [1032],
    },
    'metric-pages': {
        leagues: ['cfb', 'nfl'], routes: ['/metrics/offense-epa-per-play', '/metrics/passing-epa', '/nfl/metrics/offense-epa-per-play', '/nfl/metrics'],
        reads: ['cfb/team_summaries', 'cfb/passing', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [1073],
    },
    'guides': {
        leagues: ['cfb', 'nfl'], routes: ['/guides/rules', '/guides/playoff', '/nfl/guides/formations', '/nfl/guides/playoff'],
        reads: [], sources: ['rules only: nothing is read'], gates: ['owner-decision'], prs: [1073],
    },
    'cfb-movers': { leagues: ['cfb'], routes: ['/movers'], reads: ['cfb/ratings_weekly', 'cfb/rolling_windows', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1032] },
    'cfb-talent-results': { leagues: ['cfb'], routes: ['/talent', '/talent?view=coach'], reads: ['cfb/team_talent', 'cfb/team_summaries', 'cfb/coach_tendencies', 'nfl/players', 'cfb/team_info'], gates: ['owner-decision'], prs: [1036, 1072] },
    'cfb-hometowns': { leagues: ['cfb'], routes: ['/hometowns', '/hometowns?state=TX'], reads: ['cfb/rosters', 'cfb/team_info', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-role-changes': { leagues: ['cfb'], routes: ['/roles', '/roles?view=targets'], reads: ['cfb/adv_player_usage', 'cfb/schedule', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-transfer-classes': { leagues: ['cfb'], routes: ['/transfers', '/transfers?season=2025'], reads: ['cfb/rosters', 'cfb/usage_players', 'cfb/passing', 'cfb/usage_tackles', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-team-styles': { leagues: ['cfb'], routes: ['/styles', '/styles?view=tempo', '/styles?view=style'], reads: ['cfb/team_tendencies', 'cfb/team_summaries', 'cfb/schedule'], gates: ['owner-decision'], prs: [1036] },
    'cfb-unit-battles': { leagues: ['cfb'], routes: ['/battles', '/battles?week=8'], reads: ['cfb/matchup_line', 'cfb/adv_team_gamelog'], gates: ['owner-decision'], prs: [1036] },
    'cfb-season-review': { leagues: ['cfb'], routes: ['/team/61/review', '/team/61/review?season=2025'], reads: ['cfb/schedule', 'cfb/adv_team_gamelog', 'cfb/game_excitement', 'cfb/team_summaries', 'cfb/returning_production'], gates: ['owner-decision'], prs: [1036] },
    'cfb-playoff-history': { leagues: ['cfb'], routes: ['/playoff/history', '/playoff/history?season=2024'], reads: ['cfb/schedule'], gates: ['owner-decision'], prs: [1036] },
    'cfb-bracket-picker': { leagues: ['cfb'], routes: ['/playoff/pick', '/playoff/pick?season=2024'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-playoff-formats': { leagues: ['cfb'], routes: ['/playoff/formats', '/playoff/formats?format=24'], reads: ['cfb/poll_analytics', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-schedule-swap': { leagues: ['cfb'], routes: ['/schedule-swap', '/schedule-swap?team=2005&opponent=333&season=2025'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-win-totals': { leagues: ['cfb'], routes: ['/win-totals', '/win-totals?season=2025&week=6&wins=6'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1066] },
    'cfb-yards-projections': { leagues: ['cfb'], routes: ['/yards', '/yards?view=passers', '/yards?season=2025&week=9&view=receivers'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/player_box'], gates: ['owner-decision'], prs: [1085] },
    'cfb-breakdowns-raw': { leagues: ['cfb'], routes: ['/year/2025/team/84'], reads: ['cfb/adjusted_breakdowns'], gates: ['owner-decision'], prs: [1085] },
    'cfb-win-path': { leagues: ['cfb'], routes: ['/team/61/wins', '/team/84/wins?season=2025'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries', 'cfb/paper_index_games'], gates: ['owner-decision'], prs: [1066] },
    'cfb-line-board': { leagues: ['cfb'], routes: ['/lines', '/lines?season=2025&week=8'], reads: ['cfb/matchup_line', 'cfb/betting_lines', 'cfb/ratings_weekly', 'cfb/schedule'], gates: ['owner-decision'], prs: [1129] },
    'cfb-betting-record': { leagues: ['cfb'], routes: ['/against-the-spread', '/against-the-spread?season=2025&by=coach', '/against-the-spread?season=all&by=situation'], reads: ['cfb/matchup_line', 'cfb/betting_lines', 'cfb/schedule', 'cfb/head_coach_stints'], gates: ['owner-decision'], prs: [1129] },
    'cfb-schedule-strength': { leagues: ['cfb'], routes: ['/schedule-strength', '/schedule-strength?season=2025&sort=record'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1066] },
    'cfb-roster-continuity': { leagues: ['cfb'], routes: ['/continuity', '/continuity?season=2025&team=61'], reads: ['cfb/team_summaries', 'cfb/returning_production', 'cfb/team_portal'], gates: ['owner-decision'], prs: [1066] },
    'cfb-conference-compare': { leagues: ['cfb'], routes: ['/conference/sec?vs=big-ten'], reads: ['cfb/schedule', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1066] },
    'cfb-movers-cards': { leagues: ['cfb'], routes: ['/year/2025/type/2/week/8'], reads: ['cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1066] },
    'cfb-field-matchup': { leagues: ['cfb'], routes: ['/field-matchup', '/field-matchup?team=333&opponent=2&season=2025'], reads: ['cfb/rosters', 'cfb/game_rosters', 'cfb/usage_players', 'cfb/passing', 'cfb/usage_tackles', 'cfb/usage_st_kickers', 'cfb/usage_st_punters', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1066] },
    'cfb-transfer-players': { leagues: ['cfb'], routes: ['/transfers?team=61', '/transfers?season=2025&team=84'], reads: ['cfb/rosters', 'cfb/usage_players', 'cfb/passing', 'cfb/usage_tackles', 'cfb/team_summaries', 'cfb/team_info'], gates: ['owner-decision'], prs: [1066] },
    'cfb-bowl-eligibility': { leagues: ['cfb'], routes: ['/bowl-eligibility', '/bowl-eligibility?week=9'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-rank-builder': { leagues: ['cfb'], routes: ['/rankings/build', '/rankings/build?season=2024'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries', 'cfb/poll_analytics'], gates: ['owner-decision'], prs: [1036] },
    'cfb-award-ballot': { leagues: ['cfb'], routes: ['/ballot', '/ballot?season=2025'], reads: ['cfb/usage_players', 'cfb/passing', 'cfb/usage_tackles', 'cfb/usage_st_kickers', 'cfb/usage_st_punters', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-all-time-roster': { leagues: ['cfb'], routes: ['/all-time-roster', '/all-time-roster?team=333'], reads: ['cfb/usage_players', 'cfb/passing', 'cfb/usage_st_kickers', 'cfb/usage_st_punters', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'football-kneel-out': { leagues: ['cfb'], routes: ['/kneel'], reads: [], sources: ['rules only: nothing is read'], gates: ['owner-decision'], prs: [1036] },
    'cfb-conference-history': { leagues: ['cfb'], routes: ['/conferences/history', '/conferences/history?conference=ACC'], reads: ['cfb/team_summaries'], gates: ['owner-decision'], prs: [1036] },
    'cfb-title-paths': { leagues: ['cfb'], routes: ['/conferences/paths', '/conferences/paths?season=2025', '/conferences/paths?conference=Sun%20Belt'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1036, 1072] },
    'cfb-realignment': { leagues: ['cfb'], routes: ['/realignment'], reads: ['cfb/ratings_weekly', 'cfb/team_summaries', 'cfb/team_info'], gates: ['owner-decision'], prs: [1036, 1072] },
    'cfb-stadiums': { leagues: ['cfb'], routes: ['/stadiums', '/stadiums?sort=crowd'], reads: ['cfb/team_info', 'cfb/schedule'], gates: ['owner-decision'], prs: [1039] },
    'cfb-territory': { leagues: ['cfb'], routes: ['/territory', '/territory?season=2025&week=0', '/territory?season=2025'], reads: ['cfb/schedule', 'cfb/team_info'], sources: ['static/us-counties.json'], gates: ['owner-decision'], prs: [1039, 1179] },
    'cfb-game-records': { leagues: ['cfb'], routes: ['/records', '/records?type=bowls'], reads: ['cfb/schedule'], gates: ['owner-decision'], prs: [1039] },
    'cfb-rivalries': { leagues: ['cfb'], routes: ['/rivalries', '/rivalries?sort=close'], reads: ['cfb/schedule'], gates: ['owner-decision'], prs: [1039] },
    'cfb-milestones': { leagues: ['cfb'], routes: ['/milestones', '/milestones?season=2025'], reads: ['cfb/player_box', 'cfb/schedule', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1039] },
    'football-weekly-tendencies': { leagues: ['cfb', 'nfl'], routes: ['/tendencies', '/tendencies?season=2025&team=251', '/nfl/tendencies', '/nfl/tendencies?season=2025&view=defense&stat=pass'], reads: ['cfb/adv_team_gamelog', 'cfb/team_summaries', 'nfl/adv_team'], gates: ['owner-decision'], prs: [1311] },
    'football-tv-grid': { leagues: ['cfb', 'nfl'], routes: ['/tv', '/nfl/tv'], reads: [], sources: ["ESPN's scoreboard (KV: the scoreboard page's copy)"], gates: ['owner-decision'], prs: [1039] },
    'cfb-draft-pipeline': { leagues: ['cfb'], routes: ['/draft', '/draft?draft=all&school=333'], reads: ['nfl/players', 'cfb/team_info', 'cfb/rosters'], gates: ['owner-decision'], prs: [1072] },
    'cfb-freshman-classes': { leagues: ['cfb'], routes: ['/recruiting', '/recruiting?group=QB&team=251'], reads: ['ncaa_mfb/rosters', 'cfb/rosters', 'cfb/team_summaries', 'cfb/team_info'], gates: ['owner-decision'], prs: [1154] },
    'cfb-high-schools': { leagues: ['cfb'], routes: ['/high-schools', '/high-schools?state=TX'], reads: ['ncaa_mfb/rosters', 'cfb/team_info', 'nfl/players'], gates: ['owner-decision'], prs: [1072] },
    'cfb-honors': { leagues: ['cfb'], routes: ['/honors', '/honors?award=all-america'], reads: [], sources: ['static/cfb-honors.json'], gates: ['owner-decision'], prs: [1072] },
    'cfb-all-conference': {
        leagues: ['cfb'], routes: ['/honors?award=all-conference', '/honors?award=all-conference&conference=sun-belt&season=2015', '/honors?school=alabama'], reads: [],
        sources: ['R2: PRO_BUCKET honors/cfb-all-conference.json (Wikipedia, CC BY-SA 4.0)'], requires: ['cfb-honors'], gates: ['owner-decision'], prs: [1072, 1161],
        // the owner keeps the table out of public places, and the screenshots go on a public branch
        privateShots: true,
    },
    'cfb-coach-wins': { leagues: ['cfb'], routes: ['/head-coaches', '/head-coaches?season=2025'], reads: ['cfb/head_coach_stints', 'cfb/schedule', 'cfb/team_talent', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1082] },
    'cfb-coach-records': { leagues: ['cfb'], routes: ['/head-coaches/records', '/head-coaches/nick-saban'], reads: ['cfb/head_coach_stints', 'cfb/schedule', 'cfb/team_talent', 'cfb/team_summaries', 'nfl/head_coach_stints'], gates: ['owner-decision'], prs: [1082] },
    'cfb-coach-compare': { leagues: ['cfb'], routes: ['/head-coaches/compare?coach=nick-saban&coach=dabo-swinney&by=year'], reads: ['cfb/head_coach_stints', 'cfb/schedule', 'cfb/team_talent', 'cfb/team_summaries', 'cfb/coach_careers'], gates: ['owner-decision'], prs: [1082] },
    'cfb-coach-recent': { leagues: ['cfb'], routes: ['/head-coaches/recent'], reads: ['cfb/head_coach_stints', 'cfb/schedule', 'cfb/team_talent', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1082] },
    'cfb-coach-hot-seat': { leagues: ['cfb'], routes: ['/head-coaches/hot-seat', '/head-coaches/hot-seat?season=2025'], reads: ['cfb/head_coach_stints', 'cfb/schedule', 'cfb/team_talent', 'cfb/team_summaries'], gates: ['owner-decision'], prs: [1311] },
    'cfb-travel': { leagues: ['cfb'], routes: ['/travel', '/travel?season=2025&team=62'], reads: ['cfb/game_locations', 'cfb/schedule', 'cfb/team_info'], gates: ['owner-decision'], prs: [1082], todo: 'before promotion: cfb.game_locations has to be loaded into the database; until then the page answers 503' },
    'cfb-poll-ratings': { leagues: ['cfb'], routes: ['/rankings?view=gop&poll=ap&season=2026'], reads: ['cfb/poll_analytics', 'cfb/ratings_weekly', 'cfb/fpi_weekly', 'cfb/matchup_line'], gates: ['owner-decision'], prs: [1036, 1132] },
    'cfb-portal-team': {
        leagues: ['cfb'], routes: ['/portal?season=2026&team=61'],
        reads: ['cfb/portal_entries?source=247&in_latest=true&select=season&order=-season'], gates: ['owner-decision'], prs: [1036],
    },
    'cfb-team-pulse': { leagues: ['cfb'], routes: ['/team/61'], reads: ['cfb/schedule', 'cfb/ratings_weekly', 'cfb/portal_entries'], gates: ['owner-decision'], prs: [1036] },
    'compact-view': { leagues: ['cfb', 'nfl'], routes: ['/kneel', '/charts/trends', '/nfl/charts/trends'], reads: [], sources: ['static (the choice is localStorage in the browser)'], gates: ['owner-decision'], prs: [1039] },
    'cfb-follow-conferences': {
        leagues: ['cfb'], routes: ['/', '/standings', '/rivalries'], reads: [],
        sources: ["the page's own ESPN scoreboard and standings, and static/cfb-rivalries.json"],
        selectors: { '/rivalries': 'tr[data-follow-rivalry] input[data-follow^="r:"]:enabled' },
        gates: ['owner-decision'], prs: [1039],
    },
    'chart-embeds': {
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL, `/embed${CFB_FINAL}/win-probability`, '/nfl/embed/game/401873094/expected-points'], reads: [],
        sources: ["the game page's own payload (its plays, teams and score)"], gates: ['owner-decision'], prs: [1071],
    },
    'football-game-watch': {
        // a Plus page without a teaser: a guest is sent to /pricing
        leagues: ['cfb', 'nfl'], routes: ['/watch', '/nfl/watch'], reads: [], viewer: 'plus',
        sources: ["ESPN's scoreboard (KV: the scoreboard page's copy)", 'the shared live game copies (R2)'], gates: ['owner-decision'], prs: [1071],
    },
    'cfb-stay-or-go': { leagues: ['cfb'], routes: ['/stay-or-go', '/stay-or-go?picks=20-5'], reads: ['nfl/contracts', 'nfl/players'], gates: ['owner-decision'], prs: [1064] },
    'similar-team-seasons': { leagues: ['cfb', 'nfl'], routes: ['/year/2025/team/61', '/nfl/year/2025/team/12'], reads: ['cfb/team_summaries', 'nfl/team_summaries'], gates: ['owner-decision'], prs: [1102] },
    'nfl-coordinators': {
        leagues: ['nfl'], routes: ['/nfl/coordinators', '/nfl/coordinators?side=defense&season=2024', '/nfl/coordinators?view=all'], reads: ['nfl/coordinator_seasons'],
        gates: ['owner-decision'], prs: [1158],
        todo: 'before promotion: rebuild nfl.coordinator_seasons after the NFL files rebuild that starts 2026-12-29 is checked',
    },
    'nfl-live-cpoe': {
        leagues: ['nfl'], routes: ['/nfl/game/401873147'], reads: [],
        sources: ['processor: GET /nfl/{id}/process (advBoxScore.pass CPOE_est, CPOE_est_att)'], gates: ['owner-decision'], prs: [1166],
    },
    'cfb-daily-games': { leagues: ['cfb'], routes: ['/play'], reads: ['cfb/poll_analytics', 'cfb/schedule', 'cfb/team_summaries', 'cfb/player_seasons_wide'], gates: ['owner-decision'], prs: [1105] },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
