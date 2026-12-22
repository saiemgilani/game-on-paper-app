import type { FlagName } from '../registry';
import { NFL_PROP_COLUMNS } from '../../../resources/sdv/footballChecks';
import { breakdownColumns } from '../../../utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS } from '../../../utils/specialTeamsColumns';
import { LEAGUES } from '../../../utils/league';
import { BB, games, FINDER_PROBE, NBA_FINAL, CFB_FINAL, GOP_INBOX_PR, type FlagEvidence } from './shared';

// The season board asks for the rank beside each rate. A partial projection cannot certify it.
const luckMetrics = ['luck_fumble_rec_pct_off', 'luck_fumble_rec_pct_def', 'luck_opp_fg_pct_def'];
const luckColumns = ['pos_team', 'team_id', 'season', 'conference', 'division', 'fbs_class', ...luckMetrics, ...luckMetrics.map(k => k + '_rank')];

export const football = {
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
        leagues: ['cfb', 'nfl', ...BB], routes: ['/games/find', '/nfl/games/find', '/nba/games/find', '/mbb/games/find'],
        reads: [...(['cfb', 'nfl'] as const).map((l) => `${LEAGUES[l].sdvSchema}/game_finder`), ...games(['game_finder'])].map((r) => `${r}?${FINDER_PROBE}`),
        prs: [507, 746], evidence: [746],
    },

    // ---- basketball game page ----
    'game-story-partial': {
        // no read of its own: 'game-story' reads the game_story_* tables; this only lets a partial story through
        leagues: ['cfb'], routes: ['/game/302450005', '/game/272580024', '/game/401628333'], reads: [], requires: ['game-story'],
        selectors: { '/game/401628333': 'body:not(:has([data-story-partial])) [data-flag="game-story"]' },
        sources: ['sdv-db cfb.game_story_summary.pbp_partial (else the football fallback in utils/gameStory storyView)'],
        selector: '[data-story-partial]', prs: [858],
        todo: 'no partial story is in sdv-db until the CFB game-story rebuild of 2007-13 and 2024 (42 games), which rides the CFB reprocess; then re-capture the Data API snapshot so pbp_partial is served',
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
        // this season: a reader without Plus (the job's) is redirected from any other season to it (utils/plus.ts usageTeaserDefault)
        leagues: ['cfb', 'nfl'], routes: ['/year/2026/players/usage', '/nfl/year/2026/players/usage'],
        // the college board also needs the season's FBS list (team_summaries): no list, no board
        reads: ['cfb/usage_players', 'cfb/team_summaries', 'nfl/usage_players'],
        gates: ['owner-decision'], prs: [813],
        todo: "the NFL's 2026 usage_players counts the 49 preseason games (978 players, up to 17 games) until nfl-data's season leaderboards are rebuilt without them (NM-0572, due with the January NFL rebuild): don't promote the NFL board before then",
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
        reads: ['cfb/fpi_weekly'], gates: ['owner-decision'], prs: [869],
        todo: 'the sample game is a 2026 bowl, pregame only until it kicks off (2026-12-31): swap in a scheduled game after',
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
        reads: ['nfl/player_war'], gates: ['owner-decision'], prs: [854],
        todo: 'sdv-db catalogs and loads nfl.player_war (#415) but does not serve it yet (CATALOG_WITHOUT_SERVED_TABLE): the '
            + 'schema-snapshot PR that adds it to the generated routes must land and deploy; until then the read 404s and the block says no WAR',
    },
    'cfb-player-war': {
        // Jaron-Keawe Sagapolutele (QB, 2025) and Jeremiah Smith (WR, 2026: air yards and yards after catch apart)
        leagues: ['cfb'], routes: ['/players/5164313?season=2025', '/players/5079720?season=2026'],
        reads: ['cfb/player_war'], gates: ['owner-decision'], prs: [921],
        samples: [
            { read: 'cfb/player_war', season: 2025, filter: { player_id: 5164313 }, metrics: ['pass_war', 'war'] },
            { read: 'cfb/player_war', season: 2026, filter: { player_id: 5079720 }, metrics: ['pass_war', 'war'] },
        ],
        todo: 'Confirm the published QB and receiver rows and their rendered WAR values. Catalog registration alone is insufficient.',
    },
    'player-profile-tiles': {
        // the rushing half reads the season rushing row the page already loads (players/<id>/seasons); this adds usage_players
        leagues: ['cfb', 'nfl'], routes: ['/players/5197065?season=2025', '/nfl/players/3117251?season=2025'],
        reads: ['cfb/usage_players', 'nfl/usage_players'], gates: ['owner-decision'], prs: [855],
        todo: "the NFL's 2026 usage_players counts preseason games until nfl-data's season leaderboards are rebuilt without them (NM-0572, due with the January NFL rebuild): don't promote the NFL tiles before then",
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
    'cfb-fourth-downs': {
        leagues: ['cfb'], routes: ['/year/2025/teams/fourth-downs', '/year/2012/teams/fourth-downs'], reads: ['cfb/team_tendencies', 'cfb/team_summaries'],
        gates: ['owner-decision'], prs: [758],
    },
    'cfb-luck': {
        // 2004 has six teams with no opponent fumble or field goal on record (their cells read "-")
        leagues: ['cfb'], routes: ['/year/2025/teams/luck', '/year/2004/teams/luck'], reads: ['cfb/team_summaries'],
        gates: ['owner-decision'], prs: [921],
        samples: [
            { read: 'cfb/team_summaries', season: 2025, filter: { team_id: 333 }, columns: luckColumns, metrics: luckMetrics },
            { read: 'cfb/team_summaries', season: 2004, filter: { team_id: 333 }, columns: luckColumns, metrics: luckMetrics },
        ],
        todo: 'Confirm the API accepts the luck columns in select, then compare both boards with their published rates. Preserve legitimate missing denominators on the 2004 board.',
    },
    'cfb-plus-fourth-downs': {
        // a /plus page: the evidence job loads it signed in as the test customer (scripts/lib/journey.mjs, the JOURNEY_KEY secret)
        leagues: ['cfb'], routes: ['/plus/fourth-downs?season=2025'], reads: ['cfb/team_tendencies', 'cfb/team_summaries'],
        // its caption points at the free college Fourth Downs board, so that board goes first
        requires: ['gop-plus', 'cfb-fourth-downs'], gates: ['owner-decision'], prs: [758],
        todo: "a /plus page: not measured until the JOURNEY_KEY secret gives the evidence job the test customer's Plus session; promoting it opens nothing until 'gop-plus' is on",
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
    'penalty-breakdown': {
        leagues: ['cfb', 'nfl'], routes: ['/game/401729745', '/nfl/game/401872922'], reads: [],
        sources: ["ESPN team box and the game's penalty flags"],
        prs: [885],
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
    'static-wp-line': {
        leagues: ['cfb', 'nfl'], routes: [CFB_FINAL, '/nfl/game/401772944'], reads: [],
        sources: ["the game page's own payload (GEI, odds, the WP plays) and the season's GEI ladder it already reads"],
        prs: [688],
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
} satisfies Partial<Record<FlagName, FlagEvidence>>;
