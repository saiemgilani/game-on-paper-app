import type { FeatureState } from '../types';

export const football = {
    // Team EPA history: four seasons of offense, defense and net special teams with each game's box values.
    // Once Plus opens, one example team's season stays free, and every other team and the team page's panel are Plus's.
    'team-epa-timeline': 'preview',
    // Mobile scoreboard: one-line rows (GameCompactRow) instead of cards under
    // 768px. Desktop keeps the card grid either way.
    'scoreboard-compact': 'on',
    // #136. A browser-local shortlist above the football scoreboard. No account or cloud sync.
    'scoreboard-pins': 'preview',
    // #139: the whole desktop scoreboard card opens the game (its Stats/Preview
    // link stretched over the card, as the compact row is one link); the
    // broadcast button stays clickable above it.
    'scoreboard-card-link': 'on',
    // G12: the scoreboard's spice border gets words -- a text cue on the card
    // (and the compact row, which has no border), an accessible name on the
    // bordered card, and a legend that reads the same SPICE_LABEL map.
    'spice-cues': 'on',
    // #140: the football scoreboard card names each team by its location
    // (Missouri, Texas A&M) from md up; phones keep the abbreviation.
    'scoreboard-full-names': 'on',
    // The whole NFL surface (pages/nfl/**, the header's league switch, the
    // sitemap's /nfl URLs). Gated once in middleware: a viewer without the
    // preview cookie gets the site's 404 for any /nfl path. Promote to 'on'
    // when the NFL launches -- nothing else changes.
    'nfl': 'on',
    // "How they won it" on the football and basketball game pages (components/GameStory.astro): sdv-py's game story
    // (cfb_game_story / nfl_game_story / nba_game_story), finals only: sdv-db's nightly `{league}.game_story_*` tables through
    // the Data API (resources/gameStory.ts) where they hold the game, else the processor's (python/game_story.py; a Data
    // API-served basketball page without a row has none). The winner's three largest edges in points, the biggest
    // win-probability swing, each side's largest run and top performer. Off: no panel and no story read.
    'game-story': 'on',
    // ACC-2026-0304: the game story of a college final whose play-by-play stops before the fourth quarter, which
    // sportsdataverse-py tells on the schedule's final (summary.pbp_partial; utils/gameStory StoryView.partial) with a
    // note in the panel that the play-by-play is incomplete. Off (and outside preview): such a game has no panel, as
    // before. Inside 'game-story'.
    'game-story-partial': 'preview',
    // ACC-2026-0304: under each top performer in the football game page's "How they won it" panel, the player's box
    // score line ("15/17, 212 yds, 1 TD, 0 INT; 10 car, 74 yds, 2 TD"), from the ESPN box the page already loads
    // (advBoxScore.espn_players; utils/gameStory storyBoxLines). No line for a player ESPN's box does not list or on a
    // partial play-by-play, and none on basketball. Inside 'game-story'. Off: the name and EPA alone, as before.
    // 'on' (owner 2026-12-23).
    'game-story-box-line': 'on',
    // NM-0172 (owner 2026-12-12: "Remove duplicates"): the NFL game page's "How they won it" panel leaves out the Success Rate
    // and Turnovers edges, which the Deserved Win % box's Margin table lists right above it; the next largest edges take their
    // places (utils/gameStory marginEdges). NFL only, and only the edges that game's table has. Inside 'game-story'.
    // Off: the three largest edges whatever they are, as before.
    'game-story-no-repeats': 'preview',
    // BB-G57, every league (ACC-2026-0355, owner 2026-12-07): /games/find (college football), /nfl/games/find and
    // /<nba|wnba|mbb|wbb>/games/find?unit=&pts=&...&from=&to=&type=&ha=&res=, the game finder: every player, team or head
    // coach's game with at least the given stats over a season range, home / away, result and season type
    // (or, in basketball, one playoff round: type=<round>), the "how many N+
    // games" table and the game rows linking to their game pages, all from one read of sdv-db's /v1/<league>/game_finder
    // (BB-D41; football and the coach unit sdv-db #372: the totals and counts are the route's). Coaches for every league
    // (college from coaching-staffs-data's head coach per game: football 2004, men's 2010, women's 2011). While 'gop-plus' is on it is a Plus page (utils/plus.ts
    // isGameFinderPage), like the Plus team boards: a viewer without Plus gets the Plus card. Off: the route is the site's
    // 404. Replaces 'bball-game-finder' (#507); #596's flip of that flag is dropped on its rebase. Promoting this one is the
    // owner's call.
    'game-finder': 'preview',
    // E2 on the college football game page: the WP chart switches between our model ("Market-aware", the pregame spread
    // priced in) and the same model without the spread ("Score-only", the processed plays' home_wp_before_naive), shown only
    // when every charted play has both; the "Current" readout follows the lens. Off: the chart props are today's.
    'cfb-wp-naive-lens': 'on',
    // N3 on the NFL game page: the same two lenses. "Market-aware" is the processed play's spread WP (`vegas_wp`),
    // "Score-only" the same model's spread-free WP (`wp`, emitted per play as home_wp_before_naive). Its own flag, so the
    // NFL switch is promoted on its own. Off: the chart props are today's.
    'nfl-wp-naive-lens': 'on',
    // B2/B3 on the college football team-season page: a Schedule Effect panel from the producer's adjusted-EPA ledger
    // (team_adjustment_ledger): the season Adj EPA/Play split into the team's raw net and what its schedule adds, the three
    // games that move it most, every game's line (raw, schedule, adjusted, and its schedule share of the season value), and the
    // weights beside the number. Off: no read, and the page is today's.
    'cfb-schedule-effect': 'on',
    // N2.3 on the NFL team-season page: the same Schedule Effect panel, from nfl-data's nfl_team_adjustment_ledger (served
    // as nfl/team_adjustment_ledger; the season Adj EPA/Play of the NFL team summaries, regular season only). Its own flag,
    // so the NFL panel is promoted on its own. Off: no read, and the page as it was before the panel. 'on' (owner
    // 2026-12-10, "Promote the 2 free ones now").
    'nfl-schedule-effect': 'on',
    // N1: the NFL pregame projection (favorite, margin, win probability) on an unplayed NFL game's page and in the NFL
    // Matchup Builder, from the team summaries' net_adj_epa with sportsdataverse-py's NFL fit (NFL_PREGAME_PREDICTION in
    // resources/sdv.ts: a slope per games played, so only once both teams have 4+ games, and only on this season's
    // ratings). Off: the NFL shows no projection, as before (the CFB constants were never fit on NFL ratings). 'on'
    // (owner 2026-12-11 00:54 ET, "turn on if cfb version also available for everyone": the CFB projection has no gate).
    'nfl-pregame-projection': 'on',
    // The NFL Plus team boards (owner 2026-12-06, Option 1): /nfl/year/<y>/teams/turnover-luck (giveaways and takeaways
    // against the producer's expected turnovers, and its turnover luck) and /nfl/year/<y>/teams/situational (early downs,
    // third downs, red zone), from published nfl.team_summaries columns (routes/leaderboards.ts NFL_FLAGGED_TEAM_CATEGORIES).
    // While 'gop-plus' is on they are Plus pages (utils/plus.ts PLUS_NFL_TEAM_BOARDS). Off: the routes 404 and the
    // category menu does not offer them, as today. Promoting 'nfl-turnover-luck' while 'gop-plus' is already on: the NFL
    // season team pages cached before it still show the Five Factors Expected and Luck rows, so purge PAGE_CACHE_TAG then.
    'nfl-turnover-luck': 'preview',
    'nfl-situational': 'preview',
    // The college Plus boards' NFL twins (owner 2026-12-10, parity Q2 "All three + Drive Efficiency"), Plus pages while
    // 'gop-plus' is on like the two above (utils/plus.ts PLUS_NFL_TEAM_BOARDS); off, the route 404s and the menu does not
    // offer it. 'nfl-defense-vs-position': /nfl/year/<y>/teams/position-defense from nfl.defense_vs_position (every team,
    // postseason included). 'nfl-deserved-wins': /nfl/year/<y>/teams/deserved-wins from nfl.team_summaries' Paper Index
    // columns, 2008 on (wins are deserved_wins + luck_wins; resources/sdv.ts retrieveDeservedWins). 'nfl-drive-efficiency':
    // /nfl/year/<y>/teams/drive-efficiency, points per drive (nfl.team_tendencies) and drives and strength faced
    // (nfl.team_summaries), without the opponent-adjusted drive rating the NFL does not publish yet.
    // 'nfl-disagreed-results': the NFL week page's "Where the numbers disagreed" (components/schedule/DisagreedResults.astro)
    // from nfl.paper_index_games, 2008 on; free on the week page as the college section is.
    'nfl-defense-vs-position': 'preview',
    'nfl-deserved-wins': 'preview',
    'nfl-drive-efficiency': 'preview',
    'nfl-disagreed-results': 'preview',
    // N6 (owner 2026-12-06, "start now"): the NFL in the Plus fourth-down decision history (/plus/fourth-downs?league=nfl):
    // a team-season's graded fourth downs from nfl/espn_pbp (the ESPN-shaped NFL table that carries the bot's columns,
    // 2002+), and, before a team is picked, a season board of all 32 teams' go rate, agreement with the bot and win
    // probability left (nfl/team_tendencies). A /plus page, so Plus-only like the rest of /plus; it also needs the 'nfl'
    // site flag. The game page's per-game Fourth Down Decisions panel ('decision-summary') already covers the NFL and
    // stays free. Off: ?league=nfl is ignored and the page is today's college-only history. 'on' (owner 2026-12-07):
    // /plus itself still needs 'gop-plus', so this stays behind that preview and opens with it.
    'nfl-fourth-down': 'on',
    // The NFL Next Gen Stats player boards (ACC-2026-0181, owner 2026-12-06): /nfl/year/<y>/ngs/<passing|receiving|rushing>
    // from the Data API's nfl.ngs_passing / ngs_receiving / ngs_rushing, 2016 on (utils/ngs.ts). The season board is free;
    // a week's board (?week=N) is a Plus page while 'gop-plus' is on (utils/plus.ts isPlusGatedPage). NGS is NFL-owned data:
    // do not promote this with 'gop-plus' on before counsel answers whether Plus may show NGS-derived boards (ACC-2026-0185).
    // Off: the routes 404 and the NFL player boards do not link them, as today.
    'nfl-ngs': 'preview',
    // GoP N15 (owner 2026-12-10, "build it now"): the NFL playoff picture at /nfl/playoff-picture, the NBA standings
    // page's layout on sdv-db's daily NFL season snapshots (nfl.season_sims and nfl.season_standings: sdv-py's nflseedR
    // port and the official tiebreakers). Views: the standings with division / bye / playoff / title odds, the seed
    // distribution, the divisions, each round's odds, the wild-card bracket and the draft order; /nfl/standings links it.
    // Off: the page is the site's 404 and /nfl/standings is today's.
    'nfl-playoff-picture': 'preview',
    // The football Best Games boards (ACC-2026-0363): /best-games (college) and /nfl/best-games, the basketball board's
    // layout (BB-G29) on sdv-db's cfb/nfl game_excitement (sdv-py cfb_game_excitement / nfl_game_excitement: Game on
    // Paper's GEI, lead changes and biggest WP swing, ranked within the season, 2004 / 2002 on), and on each final game
    // page the lead changes, biggest swing and season rank beside the WP chart's GEI. The league menus list the boards
    // only once the flag is public (the CFB and NFL byte-identity captures); in preview they are reached by URL.
    // Off: both pages are the site's 404 and the game pages' WP line is today's.
    // On promotion: the football finals cached in the last 52 weeks keep today's line, and public visitors' 404s at both
    // board paths are cached, so purge (purge-game-cache, tags=game-completed) and the two board paths, then smoke both
    // boards and a final. A final's season rank waits for the season's postseason (utils/footballGei.ts rankSettlesAt,
    // February 20); the route holds such a page only until then, so the season's turn needs no purge.
    'football-best-games': 'preview',
    // Champions history (S13, owner 2026-12-15): /history/champions and /nfl/history/champions list each season's title
    // game and its winner, linked to the game and both team-season pages, from the Data API's schedules (utils/champions.ts):
    // college from cfb.schedule's postseason rows (the CFP championship from 2014; the BCS title game 2004-2013 by its note,
    // with 2004, 2005 and 2007 pinned by game id), the NFL's Super Bowl from nfl.schedule joined to nfl.espn_schedule.
    // Gated in middleware (isChampionsPath). The Seasons menu lists the page and the sitemap carries it only once the flag
    // is public. Off: both paths are the site's 404. On (owner 2026-12-22, with Akshay's agreement).
    'champions': 'on',
    // The Form page (S1, owner 2026-12-15): /year/<y>/form, /form and the /nfl twins rank players by EPA/play or success
    // rate over their last 50 to 300 dropbacks, carries or targets, and offenses over their last 150 or 300 plays, as
    // Hottest, Most Improved (then the biggest drops) or Coldest, against the window before, their form entering the season
    // or their career. Every value is the producer's (rolling_windows, full windows only); a change within one standard
    // error is gray (utils/form.ts). Gated in middleware (isFormPath). The Leaderboards menu lists the page and the sitemap
    // carries it only once the flag is public, so preview renders keep main's bytes. A Plus page once 'gop-plus' is on (owner
    // 2026-12-23): utils/plus.ts isFormPlusPage, and a reader without Plus gets the 'plus-teasers' teaser of the default view.
    // Off: every path is the site's 404.
    'form': 'preview',
    // League small multiples (S11): /charts/league and /nfl/charts/league draw every team in a conference
    // (or an NFL division) as a small EPA/play-by-week chart, offense, defense or net, all on one scale, and a press enlarges
    // one, on offense and defense against the median of the conference's teams. Every value is the producer's (team_opponent_splits, the defense being the
    // opponent's row of the same game; utils/multiples.ts). Gated in middleware (isMultiplesPath). The Charts menu lists the
    // page and the sitemap carries it only once the flag is public. Off: both paths are the site's 404. On (owner 2026-12-23).
    'league-multiples': 'on',
    // Rankings analytics (S10, owner 2026-12-15): /rankings gains a view select. Movement draws a poll's teams by week, five
    // places at a time, and lists who came in and dropped out; Volatility lists how much each week's poll moved; GoP vs Polls
    // sets the AP, Coaches or CFP committee ranking beside GoP's own ratings through the week before. /nfl/rankings is GoP
    // Power Rankings, every NFL team by week with its move. Every rank is the producer's (cfb.poll_analytics,
    // cfb.poll_week_summary, both leagues' ratings_weekly; utils/rankings.ts). The new views and the NFL page are Plus pages
    // while 'gop-plus' is on (utils/plus.ts isPlusRankingsView), with a teaser under 'plus-teasers'. The poll ranks stay free
    // (owner 2026-12-16): the poll table gains season and week selects that reach every poll week those views show, and they
    // link to it.
    // /nfl/rankings is gated in middleware. The NFL menu and the sitemap list it only once the flag is public, so preview
    // renders keep main's bytes. Off: /rankings is main's page byte for byte with no new read, whatever ?view= says, and
    // /nfl/rankings is the site's 404. On promotion: purge the 'rankings' tag (the cached page has no select) and
    // /nfl/rankings, whose public 404 is cached.
    'rankings-analytics': 'preview',
    // Talent in pregame (S16, owner 2026-12-15): a college game's pregame page adds a Roster Talent table to the matchup
    // view, each team's talent composite and blue-chip ratio for the game's season with their ranks, from the Data API's
    // cfb.team_talent (resources/sdv.ts retrieveTeamTalent: one read per season, shared by every game that season).
    // A team with no row shows a dash; no row for either team, or a failed read, renders no table. The NFL pregame and
    // the matchup builder are unchanged. Off: no table and no read. On (owner 2026-12-23): free.
    'pregame-talent': 'on',
    // Model ratings in the college matchup view (S18, owner 2026-12-15): a game's pregame page and the Matchup Builder add
    // each team's ESPN FPI with its rank and the day it is from: the Data API's cfb.fpi_weekly, one read per team-season
    // (routes/pregameModels.ts). A pregame page shows the newest FPI from before its kickoff; the builder, which compares
    // whole seasons, each season's newest (utils/pregameModels.ts pickSnapshot). FPI is ESPN's number and free to everyone
    // (owner 2026-12-16), so the page is the same for every reader and cached as today. Our preseason projected wins were
    // removed before promotion (owner 2026-12-21, ACC-2026-0423). The NFL is unchanged. Off: no table and no read.
    // On (owner 2026-12-23).
    'pregame-models': 'on',
    // The college Turnover Luck Plus board (owner 2026-12-07): /year/<y>/teams/turnover-luck, the NFL board's columns from
    // cfb.team_summaries (every season 2004 on carries them, with ranks). While 'gop-plus' is on it is a Plus page
    // (utils/plus.ts PLUS_TEAM_BOARDS), and the season team page's Five Factors table drops its Expected and Luck rows
    // (utils/fiveFactors.ts). Off: the route 404s and the category menu does not offer it, as today. Promoting it while
    // 'gop-plus' is already on: the college season team pages cached before it still show those rows, so purge PAGE_CACHE_TAG then.
    'cfb-turnover-luck': 'preview',
    // The college twins of two NFL boards (parity Q4, owner 2026-12-10 "All four now"). 'cfb-situational':
    // /year/<y>/teams/situational, the NFL Situational board's columns from cfb.team_summaries (every season carries them,
    // with ranks), a Plus page while 'gop-plus' is on (utils/plus.ts PLUS_TEAM_BOARDS). 'cfb-fourth-downs':
    // /year/<y>/teams/fourth-downs, a free board of the FBS teams' fourth-down decisions from cfb.team_tendencies, ranked
    // here (resources/sdv.ts retrieveCfbFourthDowns; cfb.team_summaries has no fourth_go_* columns). Off: the routes 404 and
    // the category menu does not offer them, as today.
    // 'cfb-fourth-downs' on (owner 2026-12-22, with Akshay's agreement): free, like the NFL's board; Plus keeps the
    // decision search (/plus/fourth-downs).
    'cfb-situational': 'preview',
    'cfb-fourth-downs': 'on',
    // S10 (parity C2, NM-0300): the college Luck board, /year/<y>/teams/luck: the share of its own fumbles a team kept, the
    // share of opponents' fumbles it took and its opponents' field-goal percentage, the public NFL Luck board's three columns
    // from cfb.team_summaries, each with the producer's rank. A free board, as the NFL's is. Off: the route 404s and the
    // category menu does not offer it.
    // 'cfb-luck' on (owner 2026-12-22, with Akshay's agreement): free, like the NFL's board.
    'cfb-luck': 'on',
    // The college season board on the Plus fourth-down history (/plus/fourth-downs before a team is picked): every FBS
    // team's go rate, agreement with the bot and win probability left, as the NFL view has ('nfl-fourth-down'), from
    // cfb.team_tendencies. Off: the college page asks for a team, as today.
    'cfb-plus-fourth-downs': 'preview',
    // The college football team-season page's Adjusted Breakdowns table, from the producer's adjusted_breakdowns release
    // (sdv-py cfb_adjusted_breakdowns): EPA/play and success rate by play type, down, half and quarter for offense and
    // defense, shrunk toward the national average by sample size, each marked Adjusted (opponent-adjusted) or Raw (where
    // adjusting did not make it more reliable), with its national rank; 2004 on, with 2004-2007 marked less reliable (low
    // play-by-play coverage). Off: no read, and the page is today's.
    'cfb-adjusted-breakdowns': 'on',
    // The college football team-season page's Special Teams table, from the producer's special_teams_phase release
    // (sdv-py cfb_special_teams_phase): EPA per kick for punting, kickoffs, punt returns and kick returns, shrunk toward
    // the national average by sample size, with a per-game value, their total and field goals over expected. Kick returns
    // are marked noisier (the one phase shrinking did not make more reliable on 2014-2023). Off: no read, and the page is today's.
    'cfb-special-teams-phase': 'on',
    // The college football team-season page's Passing Direction panel: the team's pass attempts (offense) and its
    // opponents' (defense) by depth (short / deep) and direction (left / middle / right), from the pbp table's
    // pass_depth / pass_direction / air_yards (utils/passDirection.ts). ESPN's text carries them from 2025 Week 9 on,
    // so the panel says how many attempts it charts and an earlier season reads nothing. Off: no read, and the page is today's.
    'team-pass-direction': 'on',
    // CFBE-4: the college football team-season page's Rating Trajectory panel, the team's Net Adj EPA/Play after each week
    // from the producer's ratings_weekly release (utils/ratingTrajectory.ts), its national rank on a toggle, and every
    // week in a table. Server-rendered SVG, no script. Off: no read, and the page is today's.
    'cfb-rating-trajectory': 'on',
    // CFBE-3: the college football team-season page's Schedule panel (utils/projectedSchedule.ts): finals, then every game
    // still to play with the pregame page's projected margin and win %, a projected score, the opponent's Net Adj EPA/Play
    // and rank, and expected wins = the sum of the win probabilities. Reads the season-wide team_summaries rank-neighbors
    // already makes and the season's team_opponent_splits (the game-set panel's read). Off: no new read, and the page is today's.
    'cfb-projected-schedule': 'on',
    // ACC-2026-0361 (owner 2026-12-12, NFL team-page parity): the NFL team-season page's Rating Trajectory panel, the
    // college panel on nfl-data's weekly ratings (nfl/ratings_weekly, keyed by the nflverse abbreviation, postseason
    // games through the conference championships; utils/ratingTrajectory.ts nflRatingWeeks), its league rank on a toggle and every week in a table.
    // Off: no read, and the page is today's. On (owner 2026-12-12 17:43 ET, NM-0397, "determine whether the nfl rating
    // trajectory should be behind the paywall, if not, promote it"): free, like its college twin 'cfb-rating-trajectory'
    // (utils/plus.ts gates no team-season panel). Shipped on ratings_weekly's own scale, which the panel discloses: it is
    // fit apart from the team card's Net Adj EPA/Play, so the line ends near, not on, the card's number.
    'nfl-rating-trajectory': 'on',
    // ACC-2026-0361: the NFL team-season page's Passing Direction panel, the college panel on the team's and its
    // opponents' pass attempts from nfl/espn_pbp (pass_depth / pass_direction from ESPN's play text, 2006 on; short is
    // under 16 air yards). Off: no read, and the page is today's. On (owner 2026-12-22, with Akshay's agreement): free, like
    // its college twin 'team-pass-direction'.
    'nfl-pass-direction': 'on',
    // ACC-2026-0361: average depth of target (aDOT) in the NFL team-season page's Passing Direction panel, the column its
    // college twin has. ESPN's NFL plays carry air yards on completions only, so each target's air yards come from
    // nflverse's play-by-play (nfl/pbp), matched to the same plays (2006 on). Off: no nfl/pbp read, and the page is today's.
    'nfl-target-depth': 'preview',
    // ACC-2026-0486: the NFL team-season page's Play Tendencies table: called pass, no-huddle and downfield throw shares from
    // nflverse's plays (nfl/pbp, regular season, 2006 on), motion, early-down play action and blitz shares from FTN's charting
    // (nfl/ftn_charting, 2022 on, credited), for offense and defense beside the league average (a committed file). Off: no
    // read, and the page is today's.
    // Once Plus opens, the panel is Plus's.
    'nfl-team-tendencies': 'preview',
    // ACC-2026-0495 on a live football game page (/game/<id>, /nfl/game/<id>): each minute the page takes its new render in
    // place, changing only what the server changed, so open panels, filters, sorts and the scroll stay
    // (utils/liveRefresh.ts); a final, or a render with a script the page never ran, still reloads. Off: today's reload.
    'game-live-refresh': 'on',
    // The same row's "Match my broadcast": the Latest panel's picker holds each of those renders 15 to 120 seconds, and a page
    // opened during the game, or up to 5 hours after kickoff, is covered that long (basketball/broadcastDelay.ts). Needs
    // 'game-live-refresh'. Off: no picker and no cover.
    'game-broadcast-delay': 'on',
    // ACC-2026-0362: the NFL team-season page's Team Breakdowns table: EPA/play and success rate by play type, down and
    // half for offense and defense, each with its league rank. The college Adjusted Breakdowns table on nfl-data's
    // nfl_adjusted_breakdowns (nfl/adjusted_breakdowns, regular season, 1999 on): 17 values shrunk toward the league
    // average by plays, none adjusted for opponent (no NFL split earned it), so the panel does not say adjusted. Off: no
    // read, and the page is today's.
    'nfl-team-breakdowns': 'preview',
    // ACC-2026-0362: the NFL team-season page's Special Teams table: EPA per kick and per game for punting, kickoffs and
    // both returns against an average unit, and field goals over expected. The college table on nfl-data's
    // nfl_special_teams_phase (nfl/special_teams_phase, regular season, 1999 on), with kickoffs marked noisier as kick
    // returns are. Off: no read, and the page is today's.
    'nfl-special-teams-phase': 'preview',
    // S2 (NM-0151): the player page's Passing Direction panel, the team page's table (components/team/PassDirectionTable.astro)
    // over one passer's attempts that season (passer_player_id), no side select. Read only for a season he has a passing
    // row in, from the league's first charted season (utils/passDirection.ts). Off: no read, and the page is today's. A Plus
    // section once 'gop-plus' is on (owner 2026-12-12 ~17:55 ET, "Plus with teaser"): a reader without Plus gets the panel's
    // header and the Plus card (utils/plus.ts playerSectionLocked); the middleware reads the entitlement on player pages.
    // Promoting this before 'gop-plus' (or with it): the player pages cached free carry the splits, so purge PAGE_CACHE_TAG
    // once 'gop-plus' is on, as for the college team pages above.
    'player-pass-direction': 'preview',
    // ACC-2026-0364: the NFL player page's Value block on a season view (components/player/PlayerValue.astro): his season
    // WAR and its air-yards, yards-after-catch and rushing parts from sdv-db nfl.player_war (resources/playerWar.ts
    // retrieveNflPlayerWar, by his gsis id), with the 95% interval when the release resampled drives. Off: no read, no
    // sections.war key, and the page is today's. A Plus section once 'gop-plus' is on, like the college block below (owner
    // 2026-12-31), so it stays 'preview' until then too (test/nflPlayerWar.render.test.ts holds this).
    'nfl-player-war': 'preview',
    // S15 (ACC-2026-0312): the college player page's Value block on a season view, the NFL block's twin (same component): his
    // regular-season WAR, its passing or receiving part and its rushing part from sdv-db cfb.player_war
    // (resources/playerWar.ts retrieveCfbPlayerWar, by his ESPN id), a receiver's split into air yards and yards after catch
    // from 2026, with the spread over the release's drive resamples. QBs from 2004; RBs, WRs and TEs from 2014. Off: no read,
    // no sections.war key, and the page is today's. A Plus section once 'gop-plus' is on (owner 2026-12-22 21:48 ET, "Make it a
    // Plus feature"): a reader without Plus gets the block's header and the Plus card for a player the model rates
    // (utils/plus.ts playerSectionLocked). It stays 'preview' until 'gop-plus' is 'on': before that the gate is open, so 'on'
    // would show everyone the numbers (test/cfbPlayerWar.render.test.ts holds this).
    'cfb-player-war': 'preview',
    // TFD-13 (ACC-2026-0298): the player page's Player Profile panel, season view only (components/player/PlayerProfile.astro):
    // his rushing profile (line / second-level / open-field carry shares, stuff rate, EPA per carry within one score and
    // otherwise) off the season rushing row the page already reads, and his target and share-of-team rows off one
    // usage_players read (routes/player.ts, from USAGE_FIRST_SEASON). Its aDOT row (CFB only) and red-zone share row wait on the
    // producer's `adot` and `team_rz_touches` columns and are left out until a republish carries them. Off: no read, and the
    // page is today's.
    // Once Plus opens, the panel is Plus's.
    'player-profile-tiles': 'preview',
    // ACC-2026-0361: the NFL team-season page's Schedule panel, the college 'cfb-projected-schedule' panel with the NFL
    // pregame page's projection (NFL_PREGAME_PREDICTION: a slope per games played, none until both teams have 4) and
    // expected wins = the sum of the win probabilities; no projected score. Needs 'nfl-pregame-projection' too. Off: no
    // read, and the page is today's. On (owner 2026-12-22, with Akshay's agreement): free, like its college twin.
    'nfl-projected-schedule': 'on',
    // ACC-2026-0361: the NFL scoreboard's sort row and "red zone now" strip (the college 'slate-sorts': live first,
    // closest projected margin, closest win %, game quality) from the NFL pregame projection on this season's ratings.
    // Needs 'nfl-pregame-projection' too. Off: no ratings read, and the scoreboard is today's. On (owner 2026-12-22,
    // with Akshay's agreement), ahead of the college 'slate-sorts', which stays in preview.
    'nfl-slate-sorts': 'on',
    // ACC-2026-0367: the NFL game page's player props panel, basketball's 'bball-props' for football: each player's closing
    // line for passing yards and TDs, rushing yards, receptions and receiving yards with the no-vig over chance (sdv-db's
    // nfl.player_props), beside the page's box score count. No panel when the game has no matched lines or the read fails
    // (the table is not loaded yet). Off: no read and the game page is today's. A Pro panel (NFL_PRO_FLAGS): on, it still
    // renders and reads only for a viewer whose entitlement opens /pro/odds, or a signed-in admin.
    'nfl-props': 'preview',
    // The head-coach boards for both leagues: /year/N/coaches/*, /coaches/* and
    // their /nfl twins, the header's Head Coaches section and the sitemap's
    // coach URLs. Gated in middleware exactly like 'nfl' (utils/coaches.ts
    // isCoachBoardPath). Promote to 'on' once the coach attribution is trusted.
    'coaches': 'on',
    // The CFP projection page (/playoff): sportsdataverse-py's season sims + cfbseedR tiebreakers
    // through the API (python/playoff_projection.py), the 2026 selection rules and the fixed
    // bracket, plus the committee's field from the CFP rankings. Public since #389: linked
    // under the header's Tools menu and listed in the sitemap.
    'playoff-projection': 'on',
    // The play processor's source switch (football-sources Stage 4): the game
    // page may ask the API to process a game from an alternate feed
    // (?source=shield|cbs|yahoo|fox|ncaa, the sportsdataverse-py contract's
    // registry) and renders from the API's own header when ESPN's cdn is down.
    // Nothing public changes while this is 'preview': only this path sends
    // `?source=` to the API, so the request, its cache key and the response are
    // exactly what they are today for every other viewer. Promote to 'on' once
    // an alternate adapter is trusted end to end. The basketball game pages
    // (nba/wnba/mbb/wbb, routes/basketball/game.ts) take the same `?source=`
    // under the same flag and admin session, with no header fallback.
    'source-switch': 'preview',
    // Individual player pages: /players/<espn id> and the /nfl twin, plus the
    // hrefs the leaderboard rows and the game-page usage box grow to reach them.
    // Gated in middleware exactly like 'nfl' and 'coaches' (utils/players.ts
    // isPlayerPath); the links are gated in their components, because a public
    // link into a 404 namespace is worse than no link. Promote to 'on' once the
    // player-keyed Data API routes are live and the sitemap block is filled in.
    'player-pages': 'on',
    // One team-colour decision per game (utils/misc.ts pickGameColors), a pair
    // per theme, handed to every chart on the game page (WP, EP, drive charts,
    // Deserved Win %) and the matchup radar. Off: each chart keeps its own
    // legacy colours.
    'game-colours': 'on',
    // NFL game colours that read as the team (ACC-2026-0378): Denver's charts lead with its orange, Philadelphia's
    // second colour is kelly green instead of black, and two dark colours must sit further apart (ΔE2000 30, not 20),
    // so a midnight-green-vs-navy or -black game separates; an Eagles opponent never shows its own green
    // (NM-0570), and the Bears are orange on light where their navy sits too close to the opponent's colour
    // (ACC-2026-0642). NFL game, pregame and matchup pages and the live ball-spot strip (utils/misc.ts pickNflGameColors); CFB is unchanged. Off: today's pickGameColors.
    'nfl-team-colors': 'on',
    // The Five Factors panel on the season team page (/year/N/team/<id> and the
    // /nfl twin), under Profile. Only this path adds the factor columns to the
    // team_summaries `select`, so for every other viewer the request, its cache
    // key and the page are exactly what they are today. Promote to 'on' once the
    // table has been reviewed on production data.
    'five-factors': 'on',

    // Game link previews: og:image becomes the API's 1200x630 card for the
    // game's state (utils/shareTags.ts), ?spoilers=off previews without the
    // score (head tags only; the page renders as normal), and GameHeader shows
    // a Share button beside Watch. Read in both game-page twins, PreGamePage and
    // GameHeader. Off: every head is exactly today's and ?spoilers=off is ignored.
    // The card endpoint itself is not gated (routes/shareCard.ts).
    'share-card': 'on',
    // Nearby-rank lists on the team-season and player pages: for each key
    // metric, the teams or players ranked within five places, the page's own
    // row marked. Promote once both leagues' lists have been reviewed.
    'rank-neighbors': 'on',
    // The Situational Splits panel on the season team page (/year/N/team/<id> and
    // the /nfl twin): the team's team_tendencies row by down, field, score and
    // game context, for offense or defense, ranked against the season's other
    // rows. Only this path reads team_tendencies there; for every other viewer
    // the page and its requests are unchanged.
    'team-splits': 'on',
    // Results by Opponent on the season team page (/year/N/team/<id> and the
    // /nfl twin): one bar per game from team_opponent_splits, EPA and Success %
    // per play, dropback and rush, raw or margin, with a dashed season average. Only this path
    // reads team_opponent_splits; every other viewer's requests are unchanged.
    'vs-opponent': 'on',
    // Chart Builder v2 on /charts/builder (both leagues): one control bar (Season, X, Y, Random axes,
    // Plot; 'chart-builder-players' puts a Teams / Players select first) above the chart, and a median crosshair with
    // quadrant labels. Off: today's builder.
    'chart-builder-v2': 'on',
    // Player mode on the v2 builder (roadmap S4.2; /charts/builder and the /nfl twin): a Teams / Players select in the
    // control bar; ?entity=player&category=passing|rushing|receiving plots the season's qualified players (the producer's
    // ranked rows) on two of the category's columns, as team-colour dots or team logos (no headshots, by decision), with
    // position and minimum-volume filters (?pos=, ?min=, ?mode=logos) kept in the URL. Off: ?entity= is never read and
    // the builder, its props and its one team_summaries read are today's.
    // Back to preview (owner 2026-12-13, after Jack asked whether it should be live): player mode waits for Plus.
    'chart-builder-players': 'preview',
    // ACC-2026-0609: on /charts/builder and the /nfl twin, ten ready-made charts as links above the builder, and a sentence that
    // says which teams are plotted, what each axis is and which way is better. Rendered on the server; the island is unchanged.
    'chart-presets': 'preview',
    // The team profile's Metric History (/team/<id> and the /nfl twin) draws its boxes from the national
    // distribution of team SEASONS (sdv-db `team_summaries/percentiles`, one read) instead of the team-GAME
    // ladder, and Net Statistics get boxes too. National Trends (/charts/trends and the /nfl twin) draws the same
    // distribution for the metrics team_summaries carries; its other metrics, and either page when the read
    // fails, keep the game ladder. Off: the ladder reads and today's charts, unchanged. Game pages keep the ladder.
    'team-season-bands': 'on',
    // All-time player leaderboards (S17): /all-time/players/<category> and the /nfl twin,
    // the top qualified player-seasons across every season the table has. Gated in
    // middleware like 'coaches' (routes/allTime.ts isAllTimePath); the header entry, the
    // season dropdown's All-Time option and the sitemap block read the same flag.
    'all-time-leaderboards': 'on',
    // ACC-2026-0092: a conference select and an All / Power 4 / Group of 6 select on the CFB season leaderboards
    // (/year/N/players[/category], /year/N/teams[/category]), read from ?conference=<slug>&tier=p4|g6 (utils/conferenceFilter.ts):
    // each row's conference in that season, Notre Dame counted Power, the Power 5 before 2024. The NFL boards never get
    // it. Off: neither parameter is read, and the boards and their reads are today's (the page cache keeps `tier`
    // in its key either way: utils/cacheKey.ts is one list for every route).
    'leaderboard-conference-filter': 'on',
    // TFD-5g: five consistency columns on the CFB season player boards (/year/N/players/<category>): Game σ, Floor,
    // Ceiling, Boom % and Bust % of a player's per-game EPA/play, read as published (cfbfastR-cfb-data #135;
    // utils/constants.ts SDV_PLAYER_CONSISTENCY_METRICS), in the metric dropdown too, with glossary entries that the
    // prerendered /glossary/ shows only once this is 'on' (resources/glossary.ts). The NFL, all-time and ?week= boards
    // never get them. Off: the boards, their reads and /glossary/ are today's.
    'leaderboard-consistency': 'on',
    // ACC-2026-0118 stat leaders by class: a class select (All / Freshmen / Sophomores / Juniors / Seniors) and
    // ?class=fr|so|jr|sr on the college player boards: the MBB / WBB leaderboards' Impact, WAR and POE boards and the CFB
    // season player boards (utils/classFilter.ts). The class is ESPN's season-roster listing (four classes, no redshirt or
    // fifth year); a filtered board reads its whole pool and keeps that class, players with no listed class left out. The
    // NFL, NBA, WNBA, all-time and ?week= boards never get it. Off: the parameter is not read and every board is today's.
    'leaderboard-class-filter': 'on',
    // TFD-1 weekly leaders, CFB only (resources/weeklyLeaders.ts): a Week select on /year/N/players[/category] whose
    // ?week=N board ranks that regular-season week's player games (per-game adv_passing / adv_rushing / adv_receiving,
    // FBS vs FBS, a stat line per row), and a Top performances list under the CFB scoreboard and week pages: the week's
    // five best player games by total EPA (the scoreboard's latest week with rows). Off: ?week= is never read, the
    // boards and the scoreboard are today's byte for byte, and no weekly read is made (test/weeklyLeaders.render.test.ts).
    'weekly-leaders': 'on',
    // N8 (parity Q3, owner 2026-12-10): 'weekly-leaders' for the NFL. A Week select on /nfl/year/N/players[/category] whose
    // ?week=N board ranks that regular-season week's player games (per-game adv_passing / adv_rushing / adv_receiving,
    // linked to ESPN athlete ids through the week's espn_player_box, or to the season tables' gsis ids where the rows
    // carry nflverse short names, 2002-2013), and a Top performances list under the NFL scoreboard and week pages. A
    // rusher's count is his rushes less kneel-downs, which the NFL box score counts and the EPA leaves out. Off: ?week= is
    // never read on the NFL, the boards and the scoreboard are today's byte for byte (test/nflPlayerBoards.render.test.ts).
    'nfl-weekly-leaders': 'preview',
    // N9 (parity Q3): the five consistency columns ('leaderboard-consistency') on the NFL season player boards, read as
    // the nfl-data producer publishes them on nfl.passing / rushing / receiving (same definitions as college: population
    // σ of per-game EPA/play, linear 10th / 90th percentiles, boom / bust past one σ, null under 3 games). A sort with no published
    // rank numbers players by position, equal values sharing "T-<n>" (NM-0784). Off: today's boards.
    'nfl-leaderboard-consistency': 'preview',
    // N10 (parity Q3, "also add the division filter"): an All NFL / AFC / NFC / division select on the NFL season and week
    // player boards, read from ?conference=<slug> as the college filter is (utils/conferenceFilter.ts: a division option
    // filters the rows' `division` column), each row's conference and division in that season. Off: the parameter is not
    // read on the NFL and the boards and their reads are today's. On (owner 2026-12-22, with Akshay's agreement).
    'nfl-leaderboard-division-filter': 'on',
    // Leaderboards v2 (roadmap S5 + S5.7, owner 2026-12-15) on the football season boards, both leagues. The team boards
    // read from team_summaries open with an "FBS Avg" / "NFL Avg" row (the producer's league_averages mean); a Plays column
    // carries the producer's sample behind the sorted column where it publishes one (`<metric>_n`). The player season
    // boards get the average row and a Qualified / All Players select (?qualified=all lists the non-qualifiers by volume
    // under a divider, unranked and grey). Cells keep the public boards' green to purple shading, below average included
    // (owner 2026-12-21, ACC-2026-0409). "Chart This" opens the chart builder on the sorted metric
    // (offense vs defense from a team board; Players mode from a player board, with 'chart-builder-players'), and the NFL
    // team boards get the All NFL / AFC / NFC / division select. Off: none of it is read or rendered. On (owner 2026-12-22,
    // with Akshay's agreement).
    'leaderboards-v2': 'on',
    // TFD-3: the CFB scoreboard gets a sort row (live first, the default; closest projected margin; closest win %,
    // live for games in progress; a game-quality index, from current ratings) and a "red zone now" row of the games in progress with
    // the ball inside the 20 (utils/slateSort.ts, components/schedule/SchedulePage.astro). CFB only: the NFL's is
    // 'nfl-slate-sorts', which is public. Off: `?sort=` is never read and the scoreboard is unchanged.
    'slate-sorts': 'preview',
    // N7 (ACC-2026-0140): NFL postseason cards and phone rows get an outline by conference, AFC red and NFC blue, and
    // the AFC/NFC title games and the Super Bowl the championship gold in every season (ESPN's pre-2020 notes are upper
    // case, which the public "Championship" test misses); the border guide adds a row for each outline the page's games
    // carry (utils/misc.ts nflPlayoffBorder). NFL only. Off: every new branch is behind the flag, so the cards and guide
    // are today's (test/nflPlayoffBorders.render.test.ts pins the flag-off classes, roots and guide rows).
    'nfl-playoff-borders': 'on',
    // The championship gold's text (title games on the scoreboard, the bracket's champion) and its outline button are
    // #b3a369, 2.5:1 on white: under WCAG AA. With this on, light mode darkens them (and the button's border) to #7d6e31
    // (5.1:1); the card and row outlines and dark mode are unchanged. Each gold element (GameThumb, GameCompactRow, PlayoffBracket) gets the class
    // gold-aa, read by index.css and nav-header.css; a title game's own page (GamePage, PreGamePage) puts it on the body,
    // read by championship.css (its links, outline buttons and note, and the button's hover and pressed fill under its text; --bs-primary
    // and its other fills keep #b3a369). Off: no element gets it and the page is today's byte for byte.
    // The colour is the design owner's call.
    'championship-gold-contrast': 'on',
    // The team profile as a history hub (/team/<id> and the /nfl twin): Best Seasons, Head Coaches and,
    // CFB only, Conference History tables under Seasons. Only this path reads the team's
    // coach_tendencies rows; the other two pivot the team_summaries rows the page already reads.
    'team-hub': 'on',
    // The metric registry (roadmap F13; resources/metricRegistry.ts, generated from sdv-py) on the chart builder
    // (/charts/builder and the /nfl twin): axis and select titles take the registry's label first (Rushes/Drive,
    // Off Pass Rate, ...) and start_position flips as lower-is-better, as the producer ranks it. Off: today's
    // titles and flips, byte for byte (test/metricTitles.test.ts holds them to a fixture cut from main).
    'metric-registry': 'on',
    // The Team Stats panel on the season team page (/year/N/team/<id> and the /nfl twin): the team's
    // EPA/Play, Success Rate and points over a subset of its games (?games=conf|nofcs|home|away|wins|
    // losses|last4), ranked against the same subset of every FBS (NFL) team's games, or the conference's
    // for conference games. Only this path makes the season-wide team_opponent_splits read; off, the
    // page and its requests are unchanged and ?games= is never read.
    'game-set-filter': 'on',
    // The Situations head-coach board (/coaches/situations, /year/N/coaches/situations and the /nfl
    // twins, inside the 'coaches' gate): games and win rate after a bye, in openers, in one-score
    // games and (CFB) vs ranked, from coach_tendencies / coach_careers. Off: the board select does
    // not list it, its routes 404 and the sitemap leaves it out (utils/coaches.ts coachBoardSlugs).
    'coach-situations': 'on',
    // Stat-threshold search (S15): /search/seasons and the /nfl twin, player-seasons at or above every
    // threshold from sdv-db's player_seasons_wide. Gated in middleware (utils/statSearch.ts isStatSearchPath);
    // the header's Tools entry reads the same flag. Not in the sitemap.
    'stat-search': 'on',
    // Season Finder (ACC-2026-0373): a new page for football's /search/seasons and the /nfl twin that finds every player season
    // matching up to six stats, each at least or at most a value, by season range, team, conference and position, sorted by any
    // stat, with a CSV download for subscribers. A Plus page while 'gop-plus' is on, as Season Search is. Off: Season Search at
    // the same address. Rows from sdv-db's GraphQL API (features/seasonFinder/data.ts); 'stat-search' still gates the path.
    'season-finder-v2': 'preview',
    // Team Season Finder (ACC-2026-0373): /search/team-seasons and the /nfl twin find every college or NFL team season matching
    // up to six efficiency stats, each at least or at most a value, by season range, team and conference, sorted by any stat,
    // with a CSV download for subscribers. A Plus page while 'gop-plus' is on (utils/plus.ts isTeamSeasonFinderPage). Off: the
    // route is the site's 404 and the Tools menu leaves it out.
    'team-season-finder': 'preview',
    // Question box on both season finders (ACC-2026-0457): type "NFL quarterbacks with 4,000 yards and under 10 interceptions since
    // 2015" and the finder that answers it opens with its form filled in. Fixed rules read the question, no AI model, and the words
    // they did not use are shown. It sits on the finders' pages, so it needs 'season-finder-v2' or 'team-season-finder'. Off: the
    // finders without the box.
    'season-finder-ask': 'preview',
    // Written answer above a season finder's table (ACC-2026-0457): a sentence or two saying who tops the list a question found, by how
    // much, and who was next, with links. The site writes it from the table by fixed patterns, no AI. Needs 'season-finder-ask'.
    // Off: the table alone.
    'season-finder-answers': 'preview',
    // "Try reading it with AI" under a question the fixed rules could not read in full (ACC-2026-0457): a Claude model picks the stats,
    // values, seasons, team and position, the finder's own checks drop anything it does not have, and the page shows the filled-in
    // form. Admins only while it is tested, since each press costs about a fifth of a cent. Needs 'season-finder-ask' and
    // the ANTHROPIC_API_KEY secret. Off: no button.
    'season-finder-ai-read': 'preview',
    // IF-6: on a final game, GameHeader shows "First <W>-<L> final (<span>)" when no earlier
    // completed game in the Data API schedule table ended with that score (CFB: FBS vs FBS
    // since 2001; NFL: since 1999). utils/finalScore.ts. Off: no read, the header is unchanged.
    'final-score-first': 'on',
    // TFD-15: a live game's header gets a field strip under the score: both end zones, the ball's spot, the
    // direction of play, the down and distance, and a red-zone chip (components/game/BallSpotStrip.astro, spot from
    // utils/ballSpot.ts). Off, or no scrimmage down to show: nothing rendered, the header is unchanged.
    'ball-spot-strip': 'on',
    // USAGE-LB (NM-0151 keep list): a Usage category on the player boards (/year/[year]/players/usage, college and NFL):
    // each player's share of his team's touches, targets and first downs, from sdv-py's season usage table
    // (resources/sdv.ts retrieveUsageLeaders, utils/usageBoard.ts). The other season boards link it under their title. A Plus
    // page once 'gop-plus' is on (owner 2026-12-12, "Plus with a teaser"): utils/plus.ts isUsageBoardPage, and a reader without
    // Plus gets the 'plus-teasers' teaser. Off: a 404, and the other boards are today's.
    'usage-leaderboard': 'preview',
    // G2 (NM-0211): the Drives panel opens with a condensed Drive Summary, one row per team for the whole game: drives,
    // touchdowns, field goals, punts, turnovers and average starting field position, from the payload's driveSummary
    // (sportsdataverse-py's drive summary, already sent; utils/driveSummary.ts, components/game/drives/DriveSummary.astro).
    // Off: the Drives panel is unchanged. One game's own drives on that game's page, a per-game value, so free under the
    // Plus rule (owner 2026-12-07). It was a full table in Team Stats ('on' 2026-12-12); back to preview and moved here
    // (owner 2026-12-13, Jack: not needed in Team Stats, condense it into Drives).
    // On (owner 2026-12-22, with Akshay's agreement).
    'game-drive-summary': 'on',
    // G4: a game in play (ESPN state 'in') gets an "Updated <time>" line under its header status: when /process built the data on the
    // page (the payload's `updatedAt`), localized like the season boards' "Last updated" stamp (utils/freshness.ts).
    // No in-place reload. The downloaded WP image's "| Updated" footer (utils/chartExport.ts) shows the same time only
    // with this on. Off, a final or pregame, or a payload without the time: nothing rendered. 'on' (owner 2026-12-12 17:45 ET;
    // checked live on Army-Navy 401862844 through the preview surface at 17:52 ET, before the flip): metadata, not a stat, so free.
    'game-updated-stamp': 'on',
    // G9: each team's player section on the v2 game page gets the Team Stats "Show only"
    // select (Game, quarters, halves, OT when played), each window pre-rendered from
    // advBoxScoreSpans (game/metrics/TeamPlayerStats.astro). Off: the section is unchanged.
    'player-quarter-filter': 'on',
    // Method notes (IF-3): every advanced panel says its population in one voice (utils/methodNotes.ts). The
    // season team page's player tables and Profile panel carry the season note; the game page's Team Stats title
    // carries the game note as a hover. Off: today's hand-typed subtitles.
    'method-notes': 'on',
    // Player compare: /players/compare?ids=a,b&season=N and the /nfl twin, up to four player cards
    // side by side, plus the Compare button on the player page's header card. Off: the page is
    // the site's 404 and the player page has no button.
    'player-compare': 'on',
    // Metric help on tap (N6): a "?" button beside a leaderboard column header opens that metric's glossary
    // definition in a native popover (utils/metricHelp.ts), linked to its /glossary/ anchor. Works on touch,
    // where the <abbr title> hover never shows. Off: the headers are exactly today's.
    'metric-help': 'on',
    // ACC-2026-0421: the same "?" on the NFL's season boards, with NFL definitions of their own (utils/nflMetricHelp.ts):
    // the glossary's copy is about FBS games and links to the college boards. A column with no NFL definition gets no
    // "?". Off: the NFL boards have no help, as today.
    'nfl-metric-help': 'on',
    // Metric help above the title: the leaderboard "?" moves to its own centred line above the column
    // title (both team and player boards), so the titles share one baseline in the bottom-aligned header.
    // Off: the "?" sits after the title, as today.
    'metric-help-above': 'on',
    // The football game page's Team Stats panel gets a traditional "Box Score" table (first downs,
    // total / pass / rush yards, C/ATT, 3rd and 4th down, penalties, turnovers, possession) read from
    // ESPN's box (utils/officialBox.ts officialTeamBox), full game only. Off: the panel is unchanged.
    // The player lines' ESPN counts are a fix and are not behind this flag.
    'official-team-box': 'on',
    // Full-game penalties by unit in Team Stats. Each team keeps ESPN's official
    // totals. A split requires complete play attribution and matching counts and yards.
    // On (owner 2026-12-22, with Akshay's agreement).
    'penalty-breakdown': 'on',
    // G16: the game page's Team Stats panel gets an All / Non-garbage toggle beside "Show only" (full game, college games
    // with garbage time: the processor's advBoxScoreNonGarbage, sportsdataverse-py's flag_garbage_time margins), and its
    // Overall box gets a Def Run Stop Rate row (its Power Success Rate row was dropped 2026-12-13, Jack: almost always 0%
    // or 100%). Off: the island's props and the panel are today's.
    'non-garbage-stats': 'on',
    // G18: under the linescore in Scoring Plays, each team's EPA by quarter (components/game/metrics/QuarterEpa.astro,
    // utils/quarterEpa.ts), final games only, and only when the game's net EPA lands within two touchdowns of the final
    // margin and no snap is missing its EPA. Off: the panel is the linescore and the plays, as today.
    'quarter-epa': 'on',
    // G1 (owner 2026-12-15): a "By period" button above Team Stats' Binion box opens a pop-out over the page (G30,
    // ACC-2026-0422; a View select in the panel's heading before that). It is one
    // table of every window at once (Q1-Q4, OT when played, both halves, the game) for eight team metrics, each cell
    // shaded by the team's margin over its opponent in that window, never by a season percentile (utils/periodMatrix.ts).
    // Final and live games; a payload with no quarter window gets neither. Off: the panel is as today.
    'quarter-heat-matrix': 'on',
    // G17: a "Fourth Down Decisions" panel under Team Stats, one row per team: the fourth downs the play rows'
    // Fourth Down Bot cards grade, how many agreed with the bot and the win probability lost on the rest
    // (components/game/metrics/DecisionSummary.astro, utils/fourthDown.ts). Off: no panel, no nav entry.
    'decision-summary': 'on',
    // G19: that panel leaves out the near-ties, the fourth downs where the bot's pick was less than 1 point of WP
    // ahead of the next-best option (utils/fourthDown.ts NEAR_TIE_WP_POINTS), and counts them in a muted "Within 1%"
    // column, with a caption sentence saying so. Off: the panel counts every decision, as today.
    'decision-near-ties': 'on',
    // The model prediction tracker: /predictions (college football) and /nfl, /nba, /wnba, /mbb, /wbb/predictions, each
    // league's pregame projection as its pregame page shows it (football: Net Adj EPA/play margin and win probability,
    // GameEssentials; basketball: the pregame card's rated_priors numbers) for every scheduled game, recorded before kickoff
    // by a 30-minute cron snapshot (resources/predictions.ts, worker.ts) and scored once final: accuracy, Brier score,
    // margin error and a calibration chart by season and week (basketball: month). A league whose pregame number is behind
    // a flag that is off ('nfl-pregame-projection', 'bball-pregame-projection') records nothing. The snapshot runs while this is 'preview' too, so the page has data when it
    // is promoted; it writes only KV keys under pred:v1:. Nothing is backfilled, so tracking starts from the deploy.
    // The Header's Tools menu links it. Off: the snapshot does not run, the page is the site's 404 and Tools has no link.
    'prediction-tracker': 'preview',
    // ACC-2026-0725, inside 'prediction-tracker', every league: the favorites' wins in each group of stated chances beside the wins those chances add
    // up to and the range luck leaves room for (utils/predictionRange.ts). The same records the page already scores. Off: the page as it is.
    'prediction-expected-wins': 'preview',
    // CFBE-1g: a "Drive Efficiency" category on the college team board (/year/<y>/teams/drive-efficiency): points per
    // drive (off / def / net), drives per game, the opponent-adjusted drive rating (cfb.ratings fei_*) and the
    // opponent strength each side faced, all from the Data API (routes/leaderboards.ts, resources/sdv.ts
    // retrieveDriveEfficiency), plus their glossary terms (static/glossary.json entries tagged with this flag, which
    // the prerendered /glossary keeps out until this is 'on'). Off: the category select has no such option, the URL
    // is the site's 404, and the glossary is today's.
    'cfb-drive-efficiency': 'on',
    // TFD-2g: a "Position Defense" category on the college team board (/year/<y>/teams/position-defense): what each
    // FBS defense allowed to opposing QBs, RBs, WRs and TEs (EPA/play, success rate, yards per carry / target), from
    // the Data API's cfb.defense_vs_position (routes/leaderboards.ts, resources/sdv.ts retrieveDefenseVsPosition),
    // plus its glossary term (static/glossary.json, tagged with this flag). Off: the category select has no such
    // option, the URL is the site's 404, and the glossary is today's.
    'cfb-defense-vs-position': 'on',
    // CFBE-5g: a "Deserved Wins" category on the college team board (/year/<y>/teams/deserved-wins): each team's
    // wins in the games counted (paper_index_wins, #188), deserved wins (the season sum of its per-game Deserved Win %),
    // its wins over deserved ("luck") and the luck z-score, read as published from cfb.team_summaries (cfbfastR-cfb-data
    // #138; routes/leaderboards.ts, resources/sdv.ts retrieveDeservedWins), with the season's fit span (in-sample /
    // holdout / out of sample) shown on the board, plus their glossary terms (static/glossary.json entries tagged with
    // this flag). Off: no such option, the URL is the site's 404, and the glossary is today's. On by the owner's go of
    // 2026-12-04, after the M-LUCK review (PASS-WITH-CONDITIONS, signed off; the refit on the rebuilt pbp was declined
    // and the weights kept, #641) and the Wins column (#640).
    'cfb-deserved-wins': 'on',
    // TFD-7: "Where the numbers disagreed" under a CFB week page's board (/year/<y>/type/<t>/week/<w>): the page's
    // finals in which a team with a Deserved Win % of at least 60% lost, from the Data API's per-game cfb.paper_index_games
    // (cfbfastR-cfb-data stage 67; resources/disagreedResults.ts, components/schedule/DisagreedResults.astro). A
    // model observation, labelled in-sample for a season the model was fit on. Off: no read and today's page. On
    // by the same go, after the M-LUCK review, as above.
    'disagreed-results': 'on',
    // CFBE-6: the conference ladder (/conferences, college only): each conference's rank among the Power or the Group
    // conferences, season by season since 2004, by the average of its FBS teams' opponent-adjusted EPA/play, as a
    // Chart.js island (utils/conferenceLadder.ts, components/charts/ConferenceLadderChart.svelte), plus its entry in
    // the header's Leaderboards menu. Off: the URL is the site's 404 (middleware) and the menu is today's.
    'cfb-conference-ladder': 'on',
    // TFD-4: the conference hub (/conference/<slug>, college only): one conference's averages and ladder ranks for a
    // season, every season it played, its member schools, its best defenses and a second conference beside it, from
    // the ladder's one team_summaries read (utils/conferenceHub.ts, components/conferences/ConferenceHubPage.astro), plus
    // a row of links to it under the ladder and its sitemap entries. Off: the URL is the site's 404 and the ladder links nowhere.
    'cfb-conference-hub': 'on',
    // A "Best and Most Deserving" board on /playoff (components/BestDeservingBoard.astro): each FBS team's points rating
    // against its wins above the bubble (sportsdataverse-py cfb_resume, snapshot in static/cfb_best_deserving.json from
    // scripts/update_best_deserving.py), a cut line keeping the top 12 by a weighted blend (a slider sets the weight on
    // Most Deserving), and the committee's field ringed. Off: the playoff page is byte for byte today's
    // (test/bestDeservingFlagOff.render.test.ts).
    'cfb-best-deserving': 'on',
    // ACC-2026-0171 (C): under the Best and Most Deserving board, a card per team (the 25 highest at the board's equal
    // weight) with its Best (points rating) and Most Deserving (wins above the bubble) side by side, each with its rank
    // among the board's FBS teams (components/BestDeservingBoard.astro, utils/bestDeserving.ts dualCards). The board's own
    // static snapshot, no read of its own. Off: the playoff page is today's. On (owner 2026-12-12 05:00 ET, "If they're not
    // meant for the plus/pro tier, promote it"): /playoff and its board are free (utils/plus.ts gates neither), so are the cards.
    // Like the board, they show only while the snapshot's season is CURRENT_YEAR (utils/constants.ts).
    'cfb-best-deserving-cards': 'on',
    // The football game page on phones (#540 review, follow-up 4): under 768px, one sticky "Show only" bar drives Team
    // Stats and both teams' player sections, Team Stats becomes a Box Score · Advanced · Drives · Special Teams tab set
    // (Box Score first), and an away/home toggle shows one team's player section at a time
    // (components/game/GamePhoneLayout.astro, SituationalSection.svelte `phoneTabs`). Everything it adds is phone-only:
    // from 768px up the page looks as it does today. Off: the page is byte-for-byte today's.
    'game-phone-layout': 'on',
    // The football game page's target share tree: under each team's usage table, a radial chart of its targets
    // (position group inside, receiver outside, arcs sized by share) and a target concentration (HHI) pill, drawn
    // from the processor's player_usage + team_usage rows (components/game/metrics/TargetTree.astro,
    // utils/targetTree.ts), and its glossary entry. Off: the player sections are unchanged.
    'target-tree': 'on',
    // ACC-2026-0276: the football game page's Defense lines add each defender's forced fumbles and fumble recoveries, and
    // a defender no line holds gets one from the play-by-play (sacks, interceptions, passes broken up, forced fumbles,
    // recoveries; no tackles, which nothing counted). That gives a Defense section to a team ESPN publishes no
    // defensive box for, and to the quarter and half windows that had none. From the processor's defensive_players rows
    // the payload already carries (utils/defenderPlays.ts). Off: the player sections are unchanged.
    'defender-play-credits': 'preview',
    // The season team page's target share tree (both leagues): the game page's tree over a season, summed from the
    // Data API's per-game adv_player_usage rows, cut by the Team Stats game sets (`?games=`, "vs FBS" included)
    // with a select of its own (utils/seasonTargetTree.ts, components/team/SeasonTargetTree.astro). Off: no
    // panel and no usage read.
    'season-target-tree': 'on',
    // Both target share trees colour each receiver's arc by his EPA per target against the league's that season, green above
    // and purple below, four steps deep, after a pull toward the league figure (80 targets' worth, fit on cfb
    // receiver-seasons; utils/targetEpaShade.ts). Only where the league has a figure (cfb, and nfl with 'target-tree-epa-nfl' too), and not in a season whose
    // play-by-play names few receivers on incompletions (cfb 2004, 2008, 2021-2024), a box with a targeted receiver
    // lacking target_epa (sportsdataverse-py #1486), one without the team's target count, or one naming a receiver on
    // under 80% of its targets: a note says which. Rows that carry no target_epa at all (the processor's box before its
    // sportsdataverse-py pin passes #1486) draw the grey tree with no note. Off: the arcs keep their grey.
    'target-tree-epa': 'on',
    // The same receiver colouring on the NFL's game-page tree, against NFL figures for 2008-2025 measured from
    // espn_nfl_pbp (python/tools/target_epa_base.py), not in 2002-2007, whose play-by-play names a receiver only on
    // catches. Needs 'target-tree-epa' too. The season team page's tree is coloured the same way, from the Data API's
    // nfl.adv_player_usage target_epa (utils/targetEpaShade.ts SEASON_TARGET_EPA); a table without the column answers 400
    // and the read repeats without it, which draws the grey tree. Kept as the NFL's own switch. Off: NFL arcs keep their
    // grey and the season read selects no target_epa, as before the colouring. 'on' (owner 2026-12-10, "Promote the 2
    // free ones now").
    'target-tree-epa-nfl': 'on',
    // Phone LCP step 1 (ClaudeCowork specs/2026-12-05-gop-render-blocking-css-design.md): the game page links one
    // stylesheet, public/assets/css/game-lean.css, in place of bootstrap.min, base, nav-header and dark-game. It holds
    // those four sheets' rules in the same order, less the rules no file the page renders can match
    // (scripts/lean-css.mjs, a PurgeCSS token scan; test/leanCss.test.ts fails when it is stale, and the deploy
    // regenerates it, adding rules only, so a year-cached page's old sheet hash still styles it). 261 KB of render-blocking
    // CSS becomes 93 KB; on the wire about 46 KB becomes about 21 KB.
    // Off (an admin's ?flags= override): the four links, byte-for-byte the page before the flag. A pruned or removed sheet
    // needs the purge in CLAUDE.md (Feature flags). 'on' (owner 2026-12-12, NM-0091, "Promote it"): a warm visit,
    // scoreboard then game, costs +0.03 s phone LCP (paired median, inside run-to-run noise) against the cold visit's
    // -0.2 s, since the scoreboard shares only bootstrap.min with the game page.
    'lean-game-css': 'on',
    // Phone LCP step 2 (ClaudeCowork specs/2026-12-05-gop-render-blocking-css-design.md): on a settled final, the Team
    // Stats island's props carry the Game box, the span keys and the percentile columns the Overall box ranks against;
    // the quarter, half and overtime boxes load from /game/<id>/spans.json the first time a span is picked
    // (utils/leanGameHtml.ts, routes/gameSpans.ts). About 500 KB less HTML on /game/401856682. A live game or an
    // admin's ?source= render keeps every span inline. Off: the island's props are byte-for-byte today's and spans.json is 404.
    // spans.json is bound to the spans the page read (generation, source, digest; 409 otherwise) and cached as the page is. Demoting this
    // needs purge-game-cache with tags=game-completed once the deploy is out (CLAUDE.md, Feature flags).
    // Public since 2026-12-23 (ACC-2026-0243, both owners agreed): with 'static-wp-line' below, phone LCP on six finals went from about
    // 3.9 to 2.6 s (Lighthouse, median of 5, ClaudeCowork notes/2026-12-11-gop-phone-lcp-remeasure.md).
    'lean-game-html': 'on',
    // Phone LCP step 3 (ClaudeCowork specs/2026-12-05-gop-render-blocking-css-design.md): on a football game that has plays and is not live, the Win
    // Probability heading, the no-odds note and the GEI / odds / Download Chart line render with the page
    // (components/game/WinProbabilityHead.astro) instead of inside the client:only chart, so that line, the phone LCP
    // element, paints with the page instead of after the chart's script. The chart gets staticHead and leaves them
    // out. Same markup and colours as the chart's (utils/geiRamp.ts is shared). A live game or a game with no plays
    // is unchanged. Off: the page and the chart's props are byte-for-byte today's.
    // Public since 2026-12-23 (ACC-2026-0243). Demoting it reaches cached finals only through the same purge as 'lean-game-html'.
    'static-wp-line': 'on',
    // G25 (ACC-2026-0188): the deserved-wins board offers Wins and Deserved Wins as sorts. The producer ranks neither
    // (SDV_TEAM_UNRANKED_COLUMNS), so the page ranks them itself (SDV_TEAM_SITE_RANKED_COLUMNS, routes/leaderboards.ts
    // siteRankedColumns, components/leaderboards/TeamLeaderboardTable.astro): the same teams as the default sort, ties
    // share a rank (T-n), a team without the value sorts last unranked. Off: neither is offered and ?sort= falls back.
    'deserved-wins-sort': 'preview',
    // G23 (ACC-2026-0152): the game page's Drives section gets a filter and sort bar (components/game/drives/
    // DriveFilterBar.astro, utils/driveFilters.ts): offense, period (a quarter, a half or overtime) and result (the
    // shading guide's scoring and turnover groups, then each result the game has); sort by success rate, total EPA or
    // EPA/play, best first, or game order. A page script hides and reorders the row pairs; no request. Both leagues.
    // Off: no bar and the rows carry no data attributes, so the section is byte-for-byte today's.
    'game-drive-filters': 'preview',
    // ACC-2026-0275: the game page over one quarter, half, overtime or clock range (?span=q3, ?span=3300-900): a bar of
    // links under the section nav (components/game/GameSpanBar.astro, utils/gameSpan.ts). Play lists, drives (by where
    // they started) and fourth downs follow it, team and player stats open on it (a clock range has no box score, and the
    // bar says so), and the WP chart shades it. The score, charts, Deserved Win % and story stay the full game; canonical
    // is the plain page. Both leagues. Off: no bar and ?span= does nothing, so the page is byte-for-byte today's.
    'game-span-filter': 'preview',
    // G26 (ACC-2026-0358): the Fourth Down Decisions table moves into the Team Stats panel, after the island's last
    // table (Turnovers): in the phone layout's Drives tab right under it, on desktop across the panel's foot
    // (GamePage.astro, DecisionSummary.astro `embedded`). A sibling of the island, never a slot in it, so the island's
    // markup never changes. Its own panel goes; it keeps the #decision-summary-panel anchor (a phone jump to it switches
    // tabs, GamePhoneBlock.astro) and says the rows are the full game (Team Stats has a span picker). Both leagues.
    // Off: the panel as before, byte-for-byte.
    'decision-in-team-stats': 'preview',
    // NM-0238 (owner 2026-12-12): on phones, a sideways swipe on Team Stats moves to the next or previous tab and one on
    // the player sections switches team (components/game/GameSwipeTabs.astro, gesture rules in utils/swipeTabs.ts).
    // Needs 'game-phone-layout' (its tabs and toggle); under 768px only, and it changes no layout before a swipe, so
    // first paint and CLS are unchanged. Off: the page is byte-for-byte today's. Both leagues.
    'game-swipe-tabs': 'preview',
    // The football stat surfaces print whole counts grouped by thousands ("4,191", not "4191"): the season and all-time
    // player boards, the player page's season table, Career row and summary, compare, the team page's passing, rushing
    // and receiving tables and leader lines, the pregame Players to Watch card, Season Search and the player chart
    // builder. Rates, percentages and decimals are unchanged. Both leagues. Off: every surface is byte-for-byte today's.
    //
    // ACC-2026-0382 (Jack's feedback, football half; the basketball boards group with fmtInt, #837). One rule:
    // utils/misc.ts groupCount (toLocaleString('en-US')), reached through formatPlayerMetric's and formatPlayerAxis's
    // `group`. The game page's box score and play-by-play are per-game lines and stay as they are.
    // On (owner 2026-12-22, with Akshay's agreement).
    'football-count-grouping': 'on',
    // CFBE-2 (ACC-2026-0296), Matchup Builder v2, CFB only: a site selector (neutral, at the home team, at the away team),
    // the margin and win probability with home field on a home site, a projected score for each team from the margin
    // plus sdv-py's point total (resources/sdv.ts calculatePredictedTotal, on cfb.ratings' full-season ratings and
    // tempo), expected plays a side, each team's games behind its rating, and a method caption. The ratings are read in the
    // route step (routes/matchup.ts readMatchupRatings); a failed or cut-short read shows "unavailable" and turns the page
    // no-store. Off: the builder renders
    // byte for byte as before (test/matchupBuilderV2.byteIdentity.test.ts), no cfb.ratings read, and a site in the URL
    // changes nothing. On (owner 2026-12-22, with Akshay's agreement): free.
    'cfb-matchup-builder-v2': 'on',
    // ACC-2026-0410: the Matchup Builder's notes (games counted, data source, sample, method) move from above the
    // projection to under the matchup tables, both leagues; before two team-seasons are picked they sit under the
    // prompt. Off: the notes are where they are today.
    'matchup-notes-below': 'on',
    // ACC-2026-0301 (TFD-12): a Ratings panel on the CFB season team page (/year/<y>/team/<id>), one row per rating
    // the stack publishes for the team-season, each with its value and rank, and how its weekly rank moved (utils/ratingsShelf.ts).
    // Six rows from one season-wide cfb/ratings read and the team's cfb/ratings_weekly rows: opponent-adjusted EPA per play and per drive, net, offense and
    // defense. No SRS (no table serves one) and no Elo (the schedule rows' Elo is not the stack's own). Off: no read,
    // the page byte for byte.
    'cfb-ratings-shelf': 'preview',
    // ACC-2026-0450: the Team Leaders board, /leaders/teams and the /nfl twin: any stat the chart builder plots, ranked over
    // every team-season (400 plays or more), one season (?season=) or programs averaged over their seasons (?view=programs),
    // from one team_summaries read (utils/teamLeaders.ts). The Leaderboards menu and the sitemap list it only once the flag
    // is public; in preview it is reached by URL. Off: both pages are the site's 404.
    // All-time and programs are Plus once 'gop-plus' is on. A season stays free with the selected Plus metrics and
    // companion columns reserved for subscribers (utils/chartBuilder.ts isPlusTeamMetric).
    'team-leaders': 'preview',
    // ACC-2026-0450: the Special Teams Leaders boards, /leaders/special-teams and the /nfl twin: kicking, punting, kick and
    // punt returns (?view=), all-time or one season (?season=), from usage_st_* (utils/specialTeams.ts). Listed in the
    // Leaderboards menu and the sitemap only once public. Off: both pages are the site's 404. All-time is Plus, as above.
    'special-teams-leaders': 'preview',
    // ACC-2026-0493: every team's special teams on one sortable board, /year/<y>/teams/special-teams (2014 on) and the /nfl
    // twin: the total per game, punts, kickoffs and both returns per kick, and field goals over expected, from the
    // special_teams_phase the season team pages' Special Teams table reads (resources/sdv/teamBoards.ts
    // retrieveSpecialTeamsBoard). Free: not in utils/plus.ts. Off: both pages 404 and the category menu does not offer them.
    'special-teams-board': 'preview',
    // ACC-2026-0450: the coach boards' All-Time view (/coaches/<board>?view=seasons, single coach-seasons over every year, 100 to a page) and
    // the Run/Pass Splits board (utils/coaches.ts). Off: no All-Time option, ?view= is ignored, and the splits board 404s.
    // The view is Plus, as above; careers and one season, the splits board's too, are free.
    'coach-all-time': 'preview',
    // ACC-2026-0450 box-score columns on the football player boards, both leagues: completions, attempts, Cmp %, yards,
    // yards per attempt, touchdowns and sacks taken on Passing, touchdowns on Rushing, touchdowns and yards per catch on
    // Receiving. On the season boards (free) and the all-time boards (Plus, as they already are); every value comes from the
    // rows the boards already read. College sacks in 2013 were never recorded and show as blanks. Off: the boards without
    // them. On (owner 2026-12-23).
    'player-box-columns': 'on',
    // ACC-2026-0483: /portal, how many players each FBS team, position and day accounts for in the college transfer portal
    // (losses, gains, net), 2024 on. Counts only: the players themselves stay on the Pro Portal Board, which a card
    // under the tables points to. Listed in the menu and the sitemap only once public. Off: the site's 404. On (owner 2026-12-24).
    // Once Plus opens, the season's totals and the first five teams stay free, and the rest is Plus's. Until then the page is free and whole.
    'cfb-portal-totals': 'on',
    // Count committed FBS departures with no listed destination in the selected position.
    'cfb-portal-unlisted': 'preview',
    // ACC-2026-0545: /rosters, every FBS team's recruiting talent, blue-chip ratio, returning production (2004 on) and transfers in
    // and out (2015 on), one season at a time with national ranks. College only. Values are cfb.team_talent, cfb.returning_production
    // and cfb.team_portal (utils/rosterBoard.ts); the transfer counts come from rosters, so they differ from /portal's. Listed in the
    // menu and the sitemap only once public. Off: the site's 404.
    // Once Plus opens, the board stays free, and its transfer columns are Plus's.
    'cfb-roster-board': 'preview',
    // ACC-2026-0546: /teams/compare and the /nfl twin, up to four team-seasons in columns: efficiency with national ranks, the
    // record and, in college, the roster numbers above. The picks are the URL (utils/teamCompare.ts). Listed in the menu and the
    // sitemap only once public. Off: the site's 404.
    // Once Plus opens, two teams stay free, and more teams and the transfer rows are Plus's.
    'team-compare': 'preview',
    // ACC-2026-0547: /series and the /nfl twin, the record between any two teams with every final we hold (college from 2001, the
    // NFL from its schedule table's first season), read from the league's schedule table (utils/teamGames.ts). Listed in the menu
    // and the sitemap only once public. Off: the site's 404.
    'team-series': 'preview',
    // ACC-2026-0550: /team/<id>/history and the /nfl twin, one team's record by season and situation, its postseason games, and its
    // biggest wins, worst losses and shutouts, from the same table. Linked from the team page. Off: the site's 404 and no link.
    // Once Plus opens, the record by season stays free, and the rest is Plus's.
    'team-history': 'preview',
    // ACC-2026-0558 and 0559: /team/<id>/roster, a college team's roster by position with players in the order they were used: starts,
    // then workload (utils/depthChart.ts). It is not a school's depth chart, and says so. Tiles give the roster's make-up (classes, home
    // states, players who were on another college roster the season before), and filters narrow the rows. This season's page also marks
    // the players the team's newest availability report listed (utils/availability.ts teamMarks). Linked from the team page.
    // Off: the site's 404 and no link.
    'cfb-depth-chart': 'preview',

    // ACC-2026-0561: a college player's career page shows his role season by season. A Role by Season panel lists each
    // school, his share of the offense and what came of it, marks a transfer, and says where he was drafted
    // (utils/cfbPlayerCareer.ts). Off: no panel and no read.
    // Once Plus opens, the panel is Plus's.
    'cfb-player-careers': 'preview',

    // ACC-2026-0560: a college player's season page lists the past seasons most like it. They are matched at his
    // position on volume, efficiency and share of the offense (utils/cfbSimilarSeasons.ts). Three are free once Plus
    // launched, the rest Plus. Off: no panel and no read.
    'cfb-similar-seasons': 'preview',

    // ACC-2026-0563: a college player's season page draws his EPA added up game by game, with every opponent marked
    // (utils/runningValue.ts). A Plus section once Plus launched. Off: no panel.
    'cfb-running-value': 'preview',
    // Player Score on a college player's page: his season's EPA above the position's average per game, on a scale whose 50 is the
    // typical power conference starter (utils/playerScores.ts). What it is made of is a Plus section once Plus launched. Off: no panel.
    'cfb-player-scores': 'preview',
    // ACC-2026-0300: Adjusted for Schedule on a college player's season page: his EPA per play passing, rushing or receiving beside the same number
    // with the strength of the defenses he faced taken out (utils/cfbPlayerSchedule.ts). From 2014. Receiving failed
    // its forecast tests; the owner chose to show it labeled as evening out schedules (2026-12-26). Off: no panel and no read.
    // Once Plus opens, the adjusted number stays free, and the detail is Plus's.
    'cfb-player-schedule-adjustment': 'preview',
    // Player lists by position (/players/positions/<key>): every FBS player at a position with school, conference and class filters,
    // defenders and specialists included (utils/playerLists.ts). Once Plus launched a reader without it gets the first five rows and
    // the Plus card, with no filter or sort. Off: a 404.
    'cfb-player-lists': 'preview',
    // Position rooms (/rooms): every FBS team's rooms ranked by what they produced, one room in detail, and each team's starters
    // above the typical one (utils/positionRooms.ts). The numbers behind a rank are a Plus section once Plus launched. Off: a 404.
    'cfb-position-rooms': 'preview',
    // Metric pages (/metrics and /nfl/metrics, utils/metricPages.ts): each stat of the season leaderboards at an address of its own,
    // with what it means, the five best seasons and a link to each season's leaderboard. Free. Off: a 404.
    'metric-pages': 'preview',
    // Guides (/guides and /nfl/guides, utils/guides.ts): the rules, the positions, the formations and the playoff in plain words,
    // linked to our numbers and rewritten each season. Free. Off: a 404.
    'guides': 'preview',
    // Movers (/movers): the teams and players that changed most since the week before (utils/movers.ts). The players are a Plus
    // section once Plus launched. Off: a 404.
    'cfb-movers': 'preview',
    // Talent against results (/talent): each FBS team's recruiting talent beside its adjusted net EPA a play, the season's line through
    // them and every team's distance from it (utils/talentResults.ts), its players drafted the next spring, and the head coaches by their
    // average distance (?view=coach, utils/coachTalent.ts). Off: a 404.
    'cfb-talent-results': 'preview',
    // Hometowns (/hometowns): the states FBS players grew up in as a tile map, the teams that recruit a picked state, and how close to
    // home each team recruits (utils/hometowns.ts). Off: a 404.
    'cfb-hometowns': 'preview',
    // Role changes (/roles): the players whose share of their team's carries or targets moved most over its last three games
    // (utils/roleChanges.ts). Off: a 404.
    // Once Plus opens, the first five stay free, and the rest are Plus's.
    'cfb-role-changes': 'preview',
    // Transfer classes (/transfers): how each season's transfers turned out, by team: their share of the touches, dropbacks and tackles,
    // who came back, and how often a big role survived a move (utils/transferClasses.ts). Totals only. Off: a 404.
    // Once Plus opens, the season's totals and the first five teams stay free, and the rest is Plus's.
    'cfb-transfer-classes': 'preview',
    // Offense styles (/styles): each offense on its opening drives of a half against the rest of them, its pace in close games with the
    // defenses it faced taken out, and its style in five numbers with the closest teams (utils/teamStyles.ts). Off: a 404.
    // Once Plus opens, the first five teams stay free, and the rest are Plus's.
    'cfb-team-styles': 'preview',
    // ACC-2026-0580: the GoP vs Polls view of /rankings also shows each team's move since the poll before, ESPN's FPI rank and the
    // betting market's (from closing point spreads, utils/marketRating.ts) from the same week, its preseason place, and the teams GoP and FPI
    // both have above or below the poll (utils/pollRatings.ts). Part of a Plus view, and it needs 'rankings-analytics'. Off: that view as
    // it was, without the FPI and line reads.
    'cfb-poll-ratings': 'preview',
    // Run and pass battles (/battles): a week's games with the chance before kickoff that each offense runs and passes better than the
    // average game against that defense, graded after it, and the season's record (utils/unitBattles.ts). Off: a 404.
    // Once Plus opens, past weeks stay free, and the games still to come are Plus's.
    'cfb-unit-battles': 'preview',
    // ACC-2026-0587: a college team's season review (/team/<id>/review): its record, every game
    // with its net EPA per play and excitement, its ranks, its luck (Plus) and what came back the year after (utils/seasonReview.ts),
    // linked from the team page. Off: a 404 and no link.
    'cfb-season-review': 'preview',
    // ACC-2026-0592: every College Football Playoff bracket since 2014 with its scores, records by seed, school and conference, and the
    // upsets (/playoff/history, utils/cfpHistory.ts), linked from /playoff. Off: a 404 and no link.
    'cfb-playoff-history': 'preview',
    // ACC-2026-0605: the national awards' winners and the consensus All-America teams by year and by school, from the NCAA record book
    // (/honors, utils/honors.ts, static/cfb-honors.json). Off: a 404.
    'cfb-honors': 'preview',
    // ACC-2026-0605: the all-conference teams on the honors page, from 2004: a conference's team by season with who picked each player, its
    // schools by first-team players, and a school's own list, from Wikipedia with credit (CC BY-SA 4.0). The table is private,
    // in R2 (resources/allConference.ts). Needs 'cfb-honors'. Off: the page as it was.
    'cfb-all-conference': 'preview',
    // ACC-2026-0567: the high schools with the most players on Division I rosters, by state or name, and one school's players with their
    // colleges and draft picks (/high-schools, utils/highSchools.ts), from 2023. Off: a 404.
    // Once Plus opens, the first five schools stay free, and the rest is Plus's.
    'cfb-high-schools': 'preview',
    // ACC-2026-0273: each FBS team's freshman class by position and home state, and the states whose players stay closest (/recruiting,
    // utils/freshmanClasses.ts), from 2024. Counts only, from NCAA and ESPN rosters: no commitments, stars or signing dates. Off: a 404.
    // Once Plus opens, the first five teams stay free, and the rest is Plus's.
    'cfb-freshman-classes': 'preview',
    // ACC-2026-0604: which colleges send players to the NFL (/draft, utils/draftPipeline.ts): every pick since 2008 under the school the
    // player left, by draft, round and position, a school's picks by year, and the home states of one draft. Off: a 404.
    // Once Plus opens, the first five colleges stay free, and the rest is Plus's.
    'cfb-draft-pipeline': 'preview',
    // ACC-2026-0573: college head coaches by wins above those an average coach would have with the same roster talent and schedule, over
    // careers or one season (/head-coaches, utils/headCoaches.ts, static/coach-expected-wins.json). Also shows those wins on the career and
    // compare pages. Off: a 404, and those pages without them.
    // Once Plus opens, the first five coaches and every record stay free, and wins above expected are Plus's.
    'cfb-coach-wins': 'preview',
    // ACC-2026-0574: college head coaches by any number column in a span of seasons, and each coach's career by school and season, with
    // the NFL seasons of those who had them (/head-coaches/records, /head-coaches/<coach>, utils/headCoaches.ts, utils/coachNfl.ts). Off: a 404, and coaches' names are not links.
    'cfb-coach-records': 'preview',
    // ACC-2026-0575: two to four college head coaches side by side, with their seasons lined up by calendar year or year on the job
    // (/head-coaches/compare, utils/headCoaches.ts). Off: a 404.
    // Once Plus opens, two coaches' records stay free, and the rest is Plus's.
    'cfb-coach-compare': 'preview',
    // ACC-2026-0576: every FBS team's head coach by wins against expectation over the last three seasons, with no claim about anyone's job
    // (/head-coaches/recent, utils/headCoaches.ts). Off: a 404.
    // Once Plus opens, the first five teams stay free, and the rest are Plus's.
    'cfb-coach-recent': 'preview',
    // ACC-2026-0725: the college hot seat (/head-coaches/hot-seat): how often a coach with these results was gone a year later, with the points each
    // part of the score adds and, for a past season, who was (utils/coachSeat.ts, static/coach-hot-seat.json). Results only, no news. Off: a 404.
    // Once Plus opens, the page is Plus's whole, as the coach pages beside it are.
    'cfb-coach-hot-seat': 'preview',
    // College travel, rest and time zones by team and season, /travel (ACC-2026-0549). Reads cfb.game_locations, which sdv-db has to load first: 503 until then.
    // Once Plus opens, the first five teams stay free, and the rest and the trips are Plus's.
    'cfb-travel': 'preview',
    // ACC-2026-0607: The week on TV (/tv, /nfl/tv): the scoreboard's current games by day, network and kickoff window, Eastern time, ranked
    // games in bold.
    'football-tv-grid': 'preview',
    // ACC-2026-0725: weekly tendencies (/tendencies and /nfl/tendencies): a stat for every team in every week, offense or defense, with the season, the
    // last three games and the change between them, and one team's games with every stat (utils/weeklyTendencies.ts). Off: a 404 and no menu entry.
    'football-weekly-tendencies': 'preview',
    // ACC-2026-0611: College season milestones (/milestones): the players one average game from 1,000 rushing or receiving yards, 3,000
    // passing yards or the marks above, from the official box scores.
    // Once Plus opens, who passed a mark and the first five on each other list stay free, and the rest is Plus's.
    'cfb-milestones': 'preview',
    // ACC-2026-0616: College rivalries (/rivalries): the named and trophy games, who won last, the current run and the record since 2001, each
    // opening the series page.
    'cfb-rivalries': 'preview',
    // ACC-2026-0396: College game records (/records): the most points, biggest margins, highest totals and biggest crowds since 2001, regular
    // season or bowls.
    'cfb-game-records': 'preview',
    // ACC-2026-0602: College stadiums (/stadiums): every FBS home field on a map, with capacity, opening year, elevation and this season's
    // crowds. The surface is left out: our table has it wrong for several teams.
    'cfb-stadiums': 'preview',
    // ACC-2026-0603: /territory, a map of who holds the country: each county starts with the nearest FBS stadium's team, and a win
    // over another FBS team takes all the loser holds. A step a week since 2004, with that week's captures and a table of the holders.
    'cfb-territory': 'preview',
    // ACC-2026-0595: move college teams between conferences and see how far apart and how good each league becomes (/realignment,
    // utils/realignment.ts), with the yearly games a move keeps or breaks and a map of each league, shared as a link. Off: a 404.
    // Once Plus opens, the first conferences as they stand stay free, and the rest is Plus's.
    'cfb-realignment': 'preview',
    // ACC-2026-0589: pick the league games that are left, with the standings after each league's tiebreaks, each team's title game chance and
    // who to root for (/conferences/paths, utils/titlePaths.ts): every FBS league with a title game but the American and the Mountain West, from 2024.
    // Off: a 404.
    // Once Plus opens, the first five places of one conference stay free, and the rest is Plus's.
    'cfb-title-paths': 'preview',
    // ACC-2026-0596: each conference's members by season since 2004, every change of conference, and the teams' ranks before and after one
    // (/conferences/history, utils/conferenceHistory.ts). Off: a 404.
    'cfb-conference-history': 'preview',
    // ACC-2026-0601: whether an offense can kneel out the clock from the time, the down and the defense's timeouts, by rules college and the
    // NFL share (/kneel, utils/kneelOut.ts). Off: a 404.
    'football-kneel-out': 'preview',
    // ACC-2026-0599: build one team's lineup from its real player seasons since 2014 and share it as a link (/all-time-roster,
    // utils/lineup.ts). Off: a 404.
    // Once Plus opens, one example team stays free, and every other team is Plus's.
    'cfb-all-time-roster': 'preview',
    // ACC-2026-0600: fill in an All-America team from a season's leaders at each position and share it as a link (/ballot, utils/lineup.ts).
    // Off: a 404.
    'cfb-award-ballot': 'preview',
    // ACC-2026-0597: weigh results, schedule, efficiency and margin to rank every FBS team, set beside the committee's order and graded on the
    // season's bowls (/rankings/build, utils/rankBuilder.ts). Off: a 404.
    // Once Plus opens, the first five teams at even weights stay free, and the rest is Plus's.
    'cfb-rank-builder': 'preview',
    // ACC-2026-0588: after each week, the college teams with six countable wins, the ones that can still get there with their chance, and the
    // ones that can't (/bowl-eligibility, utils/bowlEligibility.ts). Off: a 404.
    'cfb-bowl-eligibility': 'preview',
    // ACC-2026-0594: two college teams with each other's regular season, game by game (/schedule-swap, utils/scheduleSwap.ts). Off: a 404.
    // Once Plus opens, the season's first pair stays free, and picking the two teams is Plus's.
    'cfb-schedule-swap': 'preview',
    // ACC-2026-0591: each ranked team's title chance with a 4, 12, 16 or 24-team playoff, from the committee's own order
    // with a place for the best-ranked Group of 6 team past 4 (/playoff/formats, utils/playoffFormats.ts), linked from /playoff. Off: a 404 and no link.
    // Once Plus opens, the 16-team playoff's first five teams stay free, and the rest is Plus's.
    'cfb-playoff-formats': 'preview',
    // ACC-2026-0590: fill in a College Football Playoff bracket, see the chance that every pick comes true, and share it as a link
    // (/playoff/pick, utils/bracketPick.ts), linked from /playoff. Off: a 404 and no link.
    'cfb-bracket-picker': 'preview',
    // ACC-2026-0483: pick a team on /portal for its own losses and gains by position, linked from the team page's strip. Counts only:
    // the players stay on the Pro board. Off: the page without the team picker, and ?team= ignored. Preview: Saiem's decision.
    // Once Plus opens, the team picker is Plus's.
    'cfb-portal-team': 'preview',
    // ACC-2026-0571: a strip under the heading of a college team page: the next game, the team's transfer portal losses and gains, and how
    // far its rating moved with its latest counted game. Off: the page without the strip and without its reads. Preview: Saiem's decision.
    // Once Plus opens, the strip stays free, and its transfer portal part is Plus's.
    'cfb-team-pulse': 'preview',
    // ACC-2026-0617: a switch at the foot of the football data pages that hides the notes at their top, kept in the browser
    // (components/CompactView.astro). Off: no switch, no script and no style.
    'compact-view': 'preview',
    // ACC-2026-0509: follow college conferences and rivalries, free and kept in the browser. Their games come first on the scoreboard and week
    // pages, followed conferences first on /standings, followed rivalries first on /rivalries (utils/followGroups.client.ts). Off: none of it.
    'cfb-follow-conferences': 'preview',
    // ACC-2026-0608: a football game's win probability and expected points charts on pages of their own, which other sites may show in a
    // frame (/embed/game/<id>/<chart> and the /nfl twin, with our name and a link back), and the code to paste under each chart on the game
    // page (utils/chartEmbed.ts). Free, both leagues. Off: the pages are the site's 404 and the game page is byte-for-byte today's.
    'chart-embeds': 'preview',
    // ACC-2026-0606: up to six games on one page (/watch and /nfl/watch) with the score, ESPN's win chance and the last play that moved the
    // win chance ten points: chosen teams, a conference, or the closest games (utils/gameWatch.ts). A Plus page while 'gop-plus' is on. Reads
    // the scoreboard and the shared live copies, never the processor. Off: a 404, and no link.
    'football-game-watch': 'preview',
    // ACC-2026-0572: staying in college against entering the NFL draft: rookie pay by pick, the college pay that makes up for waiting a year,
    // and career odds by pick range (/stay-or-go, utils/stayOrGo.ts). Free only: its contracts may not be on a paid page. The reader types
    // the college offer; the page shows no college dollar figure. Off: a 404. Preview: Saiem's decision.
    'cfb-stay-or-go': 'preview',
    // ACC-2026-0579: after any week since 2022, each college team's projected regular-season wins, the range they should land in, the chance
    // of the number the reader picks, and the game that moves it most (/win-totals, utils/winForecast.ts). No betting lines. Off: a 404.
    // Once Plus opens, projected wins stay free, and the range and the pick-a-number odds are Plus's.
    'cfb-win-totals': 'preview',
    // ACC-2026-0582: each week's projected passing and rushing yards for college teams, and for their main passers, runners and receivers (Plus),
    // with an 80% range and what happened (/yards, utils/yardsProjection.ts). No touchdowns, fantasy points or betting lines. Off: a 404.
    'cfb-yards-projections': 'preview',
    // ACC-2026-0026: hovering an opponent-adjusted cell of a college team's Adjusted Breakdowns also shows the raw number it started from
    // (components/team/AdjustedBreakdownsTable.astro). It needs 'cfb-adjusted-breakdowns'. Off: the hover as it was, and the same read.
    'cfb-breakdowns-raw': 'preview',
    // ACC-2026-0553: a college team's wins through a season against its preseason and pregame chances, and its deserved wins (Plus)
    // (/team/<id>/wins, utils/winPath.ts), linked from the team page and the season review. Off: a 404 and no link.
    'cfb-win-path': 'preview',
    // ACC-2026-0551: how hard each FBS team's schedule has been, by side of the ball, and what is left of it (/schedule-strength,
    // utils/scheduleStrength.ts). Off: a 404.
    // Once Plus opens, the overall rank and the opponents' record stay free, and each side of the ball and what is left are Plus's.
    'cfb-schedule-strength': 'preview',
    // ACC-2026-0552: how much of each FBS roster came back, as one number since 2015, and what it has been worth (/continuity,
    // utils/rosterContinuity.ts). Off: a 404.
    // Once Plus opens, the first five teams stay free, and the rest is Plus's.
    'cfb-roster-continuity': 'preview',
    // ACC-2026-0548: the conference hub's Compare section also shows each side's middle team, top teams, record against everyone else and the
    // games between the two (utils/conferenceCompare.ts). It needs 'cfb-conference-hub'. Off: the section as it was, without the schedule reads.
    // Once Plus opens, the section as it was stays free, and these additions are Plus's.
    'cfb-conference-compare': 'preview',
    // ACC-2026-0562: the college teams whose ratings moved most that week, under the scoreboard and week pages
    // (components/schedule/WeekMovers.astro). Off: no strip and no read.
    'cfb-movers-cards': 'preview',
    // ACC-2026-0583: two college teams' usual starters across from each other on a field, by position group with its rank (/field-matchup,
    // utils/fieldMatchup.ts). Off: a 404.
    // Once Plus opens, the position group ranks stay free, and the starters are Plus's.
    'cfb-field-matchup': 'preview',
    // ACC-2026-0565: one team's transfers by name on /transfers, in and out, with what each did before and after (utils/transferMoves.ts). A
    // Plus section; it needs 'cfb-transfer-classes'. Off: the page without the section, and ?team= ignored.
    'cfb-transfer-players': 'preview',
    // ACC-2026-0299: a team season page's five most similar past seasons, on 18 measures scaled within each season (utils/teamSimilarSeasons.ts;
    // college since 2008, the NFL since 1999). One read a league, cached a day. A longer list, with all 18, is Plus once Plus launched
    // (ACC-2026-0688): turn this on before 'gop-plus' and everyone gets it until then. Off: no read and no panel.
    'similar-team-seasons': 'preview',
    // ACC-2026-0542: college football's daily games (/play), four a day, the same for everyone, dealt from finished seasons: blind résumé,
    // higher or lower, guess the player, pick the committee's top four (utils/cfbDailyGames.ts). ?date= opens one of the last 30 days. Moves
    // stay in the browser. Off: a 404.
    // Once Plus opens, today's games stay free, and the past days are Plus's.
    'cfb-daily-games': 'preview',
    // ACC-2026-0577: our spread, total and win chance for each game between two FBS teams with a line since 2024 beside the market's open and
    // close, every pick graded, with the season's record (/lines, utils/lineBoard.ts; bowls: utils/bowlLines.ts). Results on a page only: the lines are never sold or served as data. Off: a 404.
    // Once Plus opens, past weeks stay free, and this week's games are Plus's.
    'cfb-line-board': 'preview',
    // ACC-2026-0578: records against the closing spread and on totals since 2015, by team, head coach and situation (/against-the-spread,
    // utils/bettingRecord.ts). Results on a page only, as above. Off: a 404.
    // Once Plus opens, team records stay free, and the coach and situation records are Plus's.
    'cfb-betting-record': 'preview',
    // ACC-2026-0357: NFL offensive and defensive coordinators since 2002 (/nfl/coordinators, utils/nflCoordinators.ts): how each unit did, its
    // change from the year before, the players it had and what those pointed to. Talent and the expected rating are Plus. Off: a 404.
    'nfl-coordinators': 'preview',
    // NM-0559: the NFL game page's passing lines carry an estimated CPOE while the box has none (ESPN gives air yards on completions only),
    // read from the play text by the service (python/play_text_cpoe.py) and marked "(est.)", for 10 or more throws. Off: the lines are unchanged.
    'nfl-live-cpoe': 'preview',
    // ACC-2026-0569: college football availability reports (/availability, utils/availability.ts): who each team listed before its game, as its
    // conference published it through HD Intelligence, read from the public report pages and kept in KV. It names college students and the
    // source gives no license, so it is public on the owner's own decision (2026-12-31). Free. Off: a 404 and no read.
    'cfb-availability': 'on',
} as const satisfies Record<string, FeatureState>;
