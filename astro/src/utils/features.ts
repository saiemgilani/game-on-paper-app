// In-development features, hidden behind admin preview mode.
//
//   'off'      -> rendered for nobody (parked work)
//   'preview'  -> rendered only when the viewer holds a valid preview cookie
//                 (toggled from /admin; see utils/preview.ts)
//   'on'       -> rendered for everyone
//
// Ship a feature as 'preview', eyeball it on production data via the admin
// panel's Preview toggle, then PROMOTE it with a one-line 'preview' -> 'on'
// change -- promotion stays a reviewed commit, and the public path costs
// nothing (no store reads; the cookie check happens once in middleware).
//
// Usage in a component or page:
//   import { isFeatureEnabled } from '../utils/features';
//   { isFeatureEnabled('my-flag', Astro.locals) && <NewThing /> }
//
// An authenticated admin can override the resolved state for ONE request from
// the query string (?admin_view=live|preview, ?flags=name:on,name:off -- see
// utils/adminView.ts). That is an admin tool, not a flag state: the middleware
// reads those parameters only on a request carrying a valid admin session
// cookie, so nothing about a public request changes.

export type FeatureState = 'off' | 'preview' | 'on';

export const FLAGS: Record<string, FeatureState> = {
    // The rebuilt game page (#189) AND play marks (#187): public traffic gets
    // the frozen pre-v2 snapshot (components/game/classic/); the preview cookie
    // renders the new tree. Promote by flipping to 'on' and deleting classic/.
    'game-page-v2': 'on',
    // Mobile scoreboard: one-line rows (GameCompactRow) instead of cards under
    // 768px. Desktop keeps the card grid either way.
    'scoreboard-compact': 'on',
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
    // The whole NBA surface (pages/nba/**, the Header's league menu entry). Gated once
    // in middleware like 'nfl': a viewer without the preview cookie gets the site's 404
    // for any /nba path. The Blazing the Nets shooting dashboards, read live from the
    // Data API's nba_stats tables. Promote to 'on' when the design owner signs off: that is the flag flip
    // alone (PR 2 and PR 3 shipped the routes; the Header's league menu and the sitemap react to 'on',
    // see nbaHeaderOn.test.ts and sitemapNbaOn.test.ts).
    //
    // Promotion checklist: after the flip deploys, cached football pages keep the old Header (no NBA
    // entry) for up to 6 h + 6 h stale -- purge, or confirm the deploy clears the cache. Before the
    // flip, `?admin_view=live&flags=nba:on` previews the Header entry (isFeaturePublic honours the override).
    'nba': 'preview',
    // The whole WNBA surface (pages/wnba/**: the teams-index landing, the scoreboard, game pages and the shooting pages; its
    // Header menu and league-switch entry), gated in middleware like 'nba'. Promote to 'on' when the design owner signs off,
    // in a one-line commit as for 'nba': the sitemap then lists /wnba, the Header's pages and the team pages.
    'wnba': 'preview',
    // Men's college basketball (pages/mbb/**: the teams-index landing, the scoreboard, game pages and the shooting pages;
    // its Header menu and league-switch entry), gated in middleware like 'nba'. Promote to 'on' when the design owner signs
    // off, in a one-line commit: the sitemap then lists /mbb, the Header's pages and the 365 member team pages.
    'mbb': 'preview',
    // Women's college basketball (pages/wbb/**: the teams-index landing, the scoreboard, game pages and the shooting pages;
    // its Header menu and league-switch entry), gated in middleware like 'nba'. Promote to 'on' when the design owner signs
    // off, in a one-line commit: the sitemap then lists /wbb, the Header's pages and the season's 363 team pages (D38).
    'wbb': 'preview',
    // BB-G47's league hub at /nba, /wnba, /mbb and /wbb: today's games (the scoreboard's own read and cards, live first, then
    // upcoming, then final) with the market line and win probability from `{league}.game_lines` (BB-D33) where it has the
    // game, and an index of the league's pages. Off: the landing is today's (the NBA's featured team, the others' teams
    // index), byte for byte, and no game_lines read is made. On, the NBA's Nets landing moves to /nba/roster (Nov 17, #458;
    // /nba?season= redirects there), a new public URL on promotion: smoke it, and purge /nba/roster's cached 404 and the
    // cached /nba landing (tag `nba`, held six hours; the ingest purge does not clear it).
    'bball-hub': 'preview',
    // BB-G48's "Tonight" on that hub (so it shows only where 'bball-hub' is on too): the night's five best games by game score
    // from `{league}.player_box` (the board's day once the nightly has its finals, else the day before), linked to their game
    // pages, and a win-probability sparkline from `{league}.play_wp` on each final's card. Off: the hub of 'bball-hub' alone,
    // byte for byte, with no player_box or play_wp read.
    'bball-hub-tonight': 'preview',
    // BB-G49's dashboards on that hub (again only where 'bball-hub' is on): the season's top 25 by WAR from player_war (the
    // league's stats schema) and "follow a team", a picker whose choice the browser keeps (localStorage, no account, no new
    // route) and whose card is the team's last and next game, record and rank from `{league}.schedule`. Off: no such section,
    // byte for byte, and no player_war or schedule read.
    'bball-hub-dashboards': 'preview',
    // The game excitement index on the basketball game pages (nba/wnba/mbb/wbb, so inside each league's flag): the
    // GEI (sdv-py game_excitement: the processor's, python/nba_game.py, or on a Data API-served final sdv-db's
    // `{lg}.game_excitement` row) on the WP chart's line, as football prints it for a final, with its lead changes and
    // biggest WP swing beside it. Off: the chart island's props are today's, and no game_excitement read. A Data API final
    // without a row it draws from is not held the final's year. On promotion, if the leagues went public before it, purge
    // the basketball pages and cards cached while it was off (purge-game-cache, tags=nba,wnba,mbb,wbb,share-card).
    'bball-gei': 'preview',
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
    // Basketball game link previews (nba/wnba/mbb/wbb, so inside each league's flag), as 'share-card' is for football:
    // a live or final game page's og:image is its 1200x630 card (`/<league>/game/<id>/card.png`, routes/basketball/
    // shareCard.ts, python/share_card.py render_basketball): the score, the teams, the WP line and, on a final, the GEI.
    // G-R5: the player and team pages too: og:image is the season card (`/<league>/players/<id>/card.png`, `/<league>/team/<id>/card.png`,
    // routes/basketball/statCard.ts, render_basketball_stats) from the producer's shot_season_players / team_strength row and
    // its ranks, plus a Share button beside the season select.
    // A game page's ?spoilers=off shares the spoiler-free card (variant=spoilerfree: the matchup, Final or Live, the date,
    // a final's GEI; no score, detail or WP line) and a head with no score. With 'bball-series', a series page's og:image is
    // the series card (`/<league>/series/<id>/card.png`, routes/basketball/seriesCard.ts, render_basketball_series), its
    // ?spoilers=off variant the matchup and round only.
    // Off: the heads and pages are today's, byte for byte. The card endpoints are not gated (a crawler carries no cookie).
    'bball-share-card': 'preview',
    // ACC-2026-0171 (A): a "Graphic" button on the basketball player, team and final game pages (nba/wnba/mbb/wbb, so
    // inside each league's flag) that builds a 1080x1350 portrait graphic in the browser from the page's own numbers:
    // the shooting card, the team's ratings card (with 'bball-team-season''s row) or a final's score, light or dark, to
    // download or share (basketball/shareGraphic.ts, components/nba/ShareGraphicBuilder.svelte). No API or Data API read
    // of its own. Off: the pages are today's, byte for byte.
    'bball-share-builder': 'preview',
    // ACC-2026-0360: Plus's CSV export on the basketball game pages (nba/wnba/mbb/wbb, so inside each league's flag), as
    // football's: a "Download CSV" line under the header of a game with plays, linking /plus/export/<league>/<id>/plays.csv
    // and box.csv (the page's play-by-play and its team and player box, utils/plus.ts bballPlaysCsv / bballBoxCsv), read
    // the way the page reads the game (an ingested final from the Data API, else the processor). The downloads are
    // Plus's (the middleware gates /plus/**). Off: the pages are today's, byte for byte, and the export is a 404.
    'bball-csv-export': 'preview',
    // ACC-2026-0360: Plus's "My teams" on the basketball scoreboards (nba/wnba/mbb/wbb), football's MyTeamsFilter: star
    // teams, filter the day's cards to their games, and with Plus the list follows the account (/plus/api/teams, one KV key
    // per league). Off: the scoreboards are today's, byte for byte.
    'bball-my-teams': 'preview',
    // ACC-2026-0360: Season Search for basketball (/nba|wnba|mbb|wbb/search/seasons, inside each league's flag), the
    // football stat-threshold form over the Data API's {lg}.player_season_box_rates (points, rebounds, assists, games,
    // minutes; ESPN's season totals: the pros' regular season, every college game), named one team at a time from
    // player_season_stats (the generic route has no __in). A Plus page once
    // 'gop-plus' is on, as football's. Off: the paths are the site's 404 and nothing is read.
    'bball-season-search': 'preview',
    // ACC-2026-0360 (owner 2026-12-12, NM-0395): all-time player boards for basketball
    // (/nba|wnba|mbb|wbb/all-time/players/<category>, inside each league's flag), football's all-time boards over the Data
    // API's {lg}.player_career_box: the top 100 careers by points, rebounds, assists, games, minutes, or a per-game or
    // per-36 rate (careers of 500+ minutes), with a Leaderboards entry in the Header. A Plus board once 'gop-plus' is on,
    // teased like football's ('plus-teasers'). Off: the paths are the site's 404, nothing is read and the Header is today's.
    'bball-all-time': 'preview',
    // ACC-2026-0360 (owner 2026-12-12, NM-0396 "Port football's extras"): football's chart-builder extras on the basketball
    // scatter (/{nba,wnba,mbb,wbb}/scatter, inside each league's flag): a generated title, the median crosshair's corner
    // labels (Better/Worse, or High/Low for volume axes), a one-line summary, and ?x=&y= kept in the URL with a Copy link
    // button (components/nba/ScatterBuilder.svelte, nba/scatterExtras.ts). Off: the scatter pages are today's, byte for byte.
    'bball-scatter-extras': 'preview',
    // The Best Games board (BB-G29): /<league>/best-games and its Header entry, inside each league's flag. sdv-db's
    // `{lg}.game_excitement` by season, day range and team. Its own flag, so promoting the game pages' GEI line does not
    // ship the board. Off: the board is the site's 404 and the Header is today's.
    'bball-best-games': 'preview',
    // College bracketology (BB-G22): /mbb/bracketology and /wbb/bracketology and their Header entry, inside each league's
    // flag. sdv-db's daily college snapshots (season_sims, bracketology, team_resume): the projected field on the CFP
    // page's bracket component, the bubble, conference standings with projections and the team sheets. Off: the pages
    // are the site's 404 and the Header is today's.
    'bball-bracketology': 'preview',
    // Tournament odds on /<mbb|wbb>/bracketology (ACC-2026-0171 B): each team's chance to reach the Sweet 16 ..
    // win the title, from sdv-db's season_sims round columns (sdv-py simulate_season). Off: the bracket view is today's.
    // Plus (owner 2026-12-12, "Bracket free, odds Plus"; BBALL_PLUS_FLAGS): once 'gop-plus' is on, a reader without Plus gets
    // the first PLUS_TEASER_ROWS rows and the Plus card. Keep it at 'preview' until 'gop-plus' is on: before the launch the gate
    // is open (isPlusLaunched), so 'on' would show every reader the full odds; for the same reason, a 'gop-plus' rollback takes
    // this flag back to 'preview' first (test/bracketology.test.ts fails CI on 'on' here with 'gop-plus' not 'on').
    'bball-bracketology-odds': 'preview',
    // Pro standings and playoff picture (BB-G23): /nba/standings and /wnba/standings and their Header entry, inside each
    // league's flag. sdv-db's daily pro season snapshots (season_sims, season_standings, lottery_odds): the official
    // standings with playoff / play-in / lottery odds, the seed distribution (with each team's top-6 / playoff change
    // since the Monday snapshot), the NBA's divisions, the first round on the
    // CFP page's bracket component and the draft lottery. Off: the pages are the site's 404 and the Header is today's.
    'bball-playoff-picture': 'preview',
    // The team season block (BB-G5) on /<league>/team/[id], inside each league's flag: the record, the season rates with
    // ranks, the all / home / away / close / clutch splits and the schedule with each game's four factors (sdv-db's
    // team_season_rates, team_strength and game_team_rates); college adds adjusted efficiency margin and tempo. Off: no
    // read and the team page is today's, byte for byte.
    'bball-team-season': 'preview',
    // The team page's Lineups tab (BB-G3) on /<league>/team/[id], inside each league's flag: the team's 5-, 3- and 2-man
    // units over a possession gate, per 100 possessions or in totals (sdv-db's lineup_seasons). Off: no read and the team
    // page is today's, byte for byte.
    'bball-lineups': 'preview',
    // The team page's On/Off and WOWY section (BB-G4) on /<league>/team/[id], inside each league's flag: each player's team
    // on and off the floor and one player's teammate pairs (sdv-db's player_on_off and player_wowy). Off: no read and the
    // team page is today's, byte for byte.
    'bball-on-off': 'preview',
    // The Situations sections (BB-G25) on /<league>/team/[id] and /<league>/players/[id], inside each league's flag: one
    // Situation select of URLs (All / Clutch / by period / Leading / Tied / Trailing / Home / Away / Transition / Half court /
    // Garbage time out / vs top N) over the team, its players and its five-man units, or over the player's own rows (sdv-db's
    // situational_team / _player / _lineup); and on /<league>/game/[id] for a final, a Situations panel over both teams' rows in
    // the game (situational_team_games). Off: no read and the pages are today's, byte for byte.
    'bball-situational': 'preview',
    // Points over expected (BB-G15) inside each league's flag: a table in the game page's Four factors panel (each team), a
    // section on /<league>/team/[id] (the team and its shooters) and a line on /<league>/players/[id], from sdv-db's
    // shot_quality_game / shot_quality_season (BB-D9). Off: no read and the three pages are today's, byte for byte.
    'bball-poe': 'preview',
    // The player page's Impact panel (BB-G6) inside each league's flag: RAPM, adjusted RAPM, SPM, BPM, BOBAN and WAR with
    // their possessions from sdv-db's player_impact (NBA/WNBA). Off: no read and the player page is today's, byte for byte.
    // player_impact's <m>_rank / <m>_pct have shipped (#408, landed in #470): nba 2026 and 2027 and wnba 2026 each carry 16
    // _rank columns with _pct twins, so the Rank columns and shading render with no GOP change. The flag is still held at
    // 'preview' pending promotion. College's panel: RAPM (ncaa_rapm, through ncaa_player_crosswalk) and box BPM.
    'bball-impact': 'preview',
    // The player page's On/Off section (BB-G7) on /<league>/players/[id], inside each league's flag: his team on and
    // off the floor and his top teammates with and without him (sdv-db's player_on_off and player_wowy). College's rows
    // are keyed by stats.ncaa.org ids and go through ncaa_player_crosswalk (BB-D37). Off: no read and the player page is
    // today's, byte for byte.
    'bball-player-on-off': 'preview',
    // Play-style archetype chips (BB-G17) inside each league's flag, from sdv-db's player_play_styles / team_play_styles
    // (BB-D20): offense and defense on /nba/players/[id], one box-based style on the college player pages, defense with its
    // runner-up on /nba/team/[id]. The WNBA's player chips need 'wnba-play-styles' too; no team offense archetype. Off: no
    // read and both pages are today's, byte for byte.
    'bball-play-styles': 'preview',
    // The WNBA's play-style chip (NM-0406) inside 'bball-play-styles': one box-based style on /wnba/players/[id], from
    // sdv-db's wnba.player_play_styles (2006 on) read by the page's stats.wnba.com id (its wnba_player_id). Plus like the rest
    // (BBALL_PLUS_FLAGS). Off: no read and the WNBA player page is today's, byte for byte.
    'wnba-play-styles': 'preview',
    // A private-beta NBA team cap sheet (ACC-0375) at /nba/team/<id>/cap: salaries by season, cap lines, the totals band,
    // the depth chart and the picks that moved, from the private gop_team_cap.json (sportsdataverse/nba-cap-data, release
    // nba_cap_sheets) read server-side with NBA_CAP_DATA_TOKEN and kept 6 h in memory (resources/nbaCap.ts). Gated in
    // middleware (utils/nbaCap.ts isNbaTeamCapPath): anyone without the flag gets the site's 404. A Plus reader (or an admin)
    // gets the sheet, a preview viewer without Plus the Plus card; fields the file lists in admin_only_fields are removed
    // server-side for everyone but an admin. Every render is no-store. Stays preview (owner D5).
    'nba-team-cap-sheet': 'preview',
    // WAR, VORP and EPV added (BB-G27) inside each league's flag: the player page's Value block, WAR always with its 90%
    // interval, from sdv-db's player_war (BB-D26) and, from 2021-22, epv_player_seasons (sdv-db #223); it closes the
    // Impact panel (a section of its own with 'bball-impact' off), whose own WAR then reads "Impact WAR". Off: no read and the player page is today's, byte for byte.
    'bball-war': 'preview',
    // Basketball player compare (BB-G13) inside each league's flag: /<league>/players/compare?ids=a,b&season=N, football's
    // compare page ('player-compare', #359) with up to four cards of the Impact, Value and shooting rows the player page
    // reads, plus the Compare button on /<league>/players/[id]. Off: the page is the site's 404 and the player page is
    // today's, byte for byte.
    'bball-compare': 'preview',
    // The NBA player page's Play types and Defense panels (BB-G19), from 2015-16: his Synergy play types at both ends with
    // stats.nba.com's frequency, PPP and percentile (sdv-db nba_stats.synergy), his hustle line (hustle_player) and, from
    // 2017-18, his matchups by position and the players he guarded most (matchups_rollup, matchups). Off: no read and the
    // player page is today's, byte for byte.
    'bball-play-types': 'preview',
    // The player page's Career panel (BB-G54) inside each league's flag: one row per season of sdv-db's player_war (rating,
    // WAR, VORP; all four leagues) and, for the NBA/WNBA, player_impact's RAPM and BPM. A click on a ranked number opens its
    // producer rank, cohort, percentile and sample; the foot row is his percentile by season. Off: no read, today's page.
    'bball-career': 'preview',
    // The player and team pages' Shot profile (BB-G51) inside each league's flag: rim / mid-range / corner 3 / above-the-break
    // 3 attempts, share, FG% and assisted share with the producer's ranks, from sdv-db's player_shot_zones / team_shot_zones
    // (BB-D35), the team's allowed side, and where the points come from. Off: no read, today's pages byte for byte.
    'bball-shot-profile': 'preview',
    // nba.com's Inside the Game numbers inside each league's flag (resources/insideTheGame.ts): on the NBA player page his
    // shot quality, gravity, leverage, best handle scores and dunk scores (2025-26 on; dunks 2024-25 on), and on the NBA
    // team page zone defense and the team's leaders. The WNBA player panel and the NBA game report (2026-27 on) are built
    // but held off by SERVED in resources/insideTheGame.ts until sdv-db serves their routes. Off: no read, today's pages
    // byte for byte.
    'bball-inside-the-game': 'preview',
    // Season impact and Current impact (BB-G56) as two rows of the NBA player page's Impact table, inside 'nba': the
    // season's prior-informed RAPM (player_impact's reml_rapm, BB-D38) beside his expected impact as of the season's latest
    // weekly date (current_impact, BB-D39), each with its prior in the hover and Current impact's date in the table caption.
    // NBA from 2006-07 only. Off: no read and the player page is today's, byte for byte.
    'bball-current-impact': 'preview',
    // The same Season impact / Current impact rows on the WNBA player page, and the WNBA Impact board's Season vs Current
    // view (NM-0407): wnba.player_impact's reml_rapm trio (BB-D38, WNBA box prior) and wnba.current_impact (BB-D39 at SDs
    // fit on WNBA seasons), 2007 on. Off: no read, the WNBA pages are today's, byte for byte. On (owner 2026-12-13 ~06:05 ET,
    // NM-0434, "Promote now"; both releases loaded in sdv-db 05:30 ET): it renders wherever 'wnba' does (still 'preview', so
    // preview viewers until the WNBA goes public) and the leaderboard view needs 'bball-leaderboards-v2' too. A
    // BBALL_PLUS_FLAGS member: Plus-only once 'gop-plus' launches. Nothing public is cached for it while 'wnba' is
    // 'preview' (preview renders are no-store, withPreviewCacheGuard; anonymous viewers get the 404), so the purge of
    // /wnba/players/* and /wnba/leaderboards* (a cached ?impact=current is the Impact board) belongs to the 'wnba' flip.
    // EARLY_POSS (utils/currentImpact.ts) is the NBA's cutoff, kept for the WNBA.
    'wnba-current-impact': 'on',
    // Team strength (BB-G24) inside the season block, so it needs 'bball-team-season' too: adjusted net rating, strength
    // of schedule, strength of victory and pace, each with its league rank (sdv-db's team_strength, BB-D19). Off: the
    // block is BB-G5's, byte for byte.
    'bball-team-strength': 'preview',
    // BB-G60: /<league>/teams/compare?ids=&season=, two to four teams' season blocks side by side (the player compare
    // page's layout): each team's team_season_rates all split and team_strength rows, the team page's reads, with the
    // producer's ranks and percentiles. Off: the route is the site's 404.
    'bball-team-compare': 'preview',
    // BB-G59: /<league>/series (a season's playoff series by round) and /<league>/series/<id> (one series: the game strip
    // with the series score after each game, both teams' totals, each player's per-game line and his shift from the regular
    // season), NBA and WNBA, read from sdv-db's playoff_series_games / _teams / _players (sdv-py BB-D43). Off: both routes
    // are the site's 404. MBB / WBB: /<league>/tournaments (a season's tournaments, each with its teams' runs) and
    // /<league>/tournaments/<run_id> (one team's run in the NCAA tournament, a conference tournament, the NIT ...), from
    // tournament_run_games / _teams / _players.
    'bball-series': 'preview',
    // BB-G57, every league (ACC-2026-0355, owner 2026-12-07): /games/find (college football), /nfl/games/find and
    // /<nba|wnba|mbb|wbb>/games/find?unit=&pts=&...&from=&to=&type=&ha=&res=, the game finder: every player, team or head
    // coach's game with at least the given stats over a season range, home / away, result and season type, the "how many N+
    // games" table and the game rows linking to their game pages, all from one read of sdv-db's /v1/<league>/game_finder
    // (BB-D41; football and the coach unit sdv-db #372: the totals and counts are the route's). Coaches for the NBA, WNBA
    // and NFL, the leagues with a head coach of record per game. While 'gop-plus' is on it is a Plus page (utils/plus.ts
    // isGameFinderPage), like the Plus team boards: a viewer without Plus gets the Plus card. Off: the route is the site's
    // 404. Replaces 'bball-game-finder' (#507); #596's flip of that flag is dropped on its rebase. Promoting this one is the
    // owner's call.
    'game-finder': 'preview',
    // BB-G58: four-factor point accounting, inside 'bball-team-season' (the season block's factor-points table) and
    // 'bball-lineups' (a Four-factor points basis): the net rating per 100 split into eFG, turnover, rebounding and
    // free-throw points against the league average, for offense and defense, read from sdv-db's team_season_rates and
    // lineup_seasons (sdv-py BB-D42; the parts add up to the net rating). Off: the block and tab are unchanged.
    'bball-factor-points': 'preview',
    // BB-G61: a Depth ladder section on /<league>/team/[id]: the team's players on the producer's WAR tiers (sdv-db's
    // roster_tiers: Star, Starter, Rotation, Bench, Fringe by WAR percentile among the players over a possession floor, a traded
    // player on each of his teams; sdv-py BB-G61; college ?tiers=d1|conference) beside the league's
    // median players per team in each tier (roster_tier_shape). No tier, no rung; a season with no ladder yet has no section.
    // Off: no read, no section.
    'bball-depth-ladder': 'preview',
    // BB-G62 (ACC-2026-0354): 2-for-1s, NBA and WNBA. On /<league>/team/[id], a card beside the league average: how often the
    // team shoots early to get the ball back when it gets it with 33 to 46 seconds left in a period, how often it does get it
    // back, and the net points gap between going and holding at the same second on the clock. On /<league>/game/[id] for a
    // final, a mark on the shot that began each one. Read from the stats possession log (sdv-db's possessions, sdv-py BB-D44);
    // a season whose log has no 2-for-1 columns yet shows neither. Off: no read, and both pages are unchanged.
    'bball-two-for-one': 'preview',
    // BB-G14: the game-set filter (?games=all|home|away|close|clutch|conference|playoffs|wins|losses|last5|last10|last20) on
    // /<league>/team/[id], inside 'bball-team-season' (All / Home / Away / Close / Clutch are that block's producer split
    // rows; Wins / Losses / last N / college Conference games sum the team's team_game_possessions rows, read
    // only for those sets), and on /<league>/players/[id] over the page's own per-game shot rows (no extra read; the
    // explorer starts from the set). Off: ?games= is never read, the pages and their requests are unchanged.
    'bball-game-set': 'preview',
    // BB-G50: advanced game logs. /<league>/players/[id]: each game's box with TS%, usage, on-court possessions, +/- and
    // ratings, points over expected and EPV added (game_player_rates, shot_quality_game, game_player_impact,
    // epv_player_games; college reaches the last two through ncaa_player_crosswalk). /<league>/team/[id], inside
    // 'bball-team-season': each game's four factors and ratings plus game_flow. Cells shaded against the season, a consistency line, and under
    // 'bball-game-set' the chosen set's games. Off: no read and both pages unchanged.
    'bball-game-logs': 'preview',
    // BB-G53: schedule context and rotation on /<league>/team/[id], inside 'bball-team-season'. The schedule gains each game's
    // rest (back-to-back, third in four nights), road-trip position, opponent strength (team_strength) and closing line with
    // the ATS result (game_lines, where lines exist), plus the ATS and back-to-back records; a Rotation section adds a minutes
    // strip (players x games, starts marked) from player_box. Off: none of the three reads and the page unchanged.
    'bball-schedule-context': 'preview',
    // ACC-2026-0067: the trend board and the starting-five split on /<league>/team/[id], inside 'bball-team-season'. The board
    // plots every team's win% against its margin per game with the producer's Pythagorean expectation (team_luck, BB-D22;
    // college shows the team's conference, ?trend=d1 all of Division I); the split, under the Rotation strip (so with
    // 'bball-schedule-context' on too), is the team's possession-weighted ratings before and after its latest starting-five
    // change, with the season's changes on expand. Off: no team_luck read, and neither panel renders.
    'bball-team-trend': 'preview',
    // The game page's Impact box and Lineups used (BB-G1) on /<league>/game/[id] for a final, inside each league's flag:
    // each side's on-court minutes, possessions, +/- and ratings and its five most-used units (sdv-db's game_player_impact
    // and game_lineups_used, BB-D6). Names link to player pages: a pro's stats id is his page's id; college maps through
    // ncaa_player_crosswalk (BB-D37) and leaves a player with no pair unlinked. Off: no read and the game page is today's,
    // byte for byte.
    'bball-impact-box': 'preview',
    // BB-G28's Game flow: on /<league>/game/[id] for a final, the panel in football's drive-chart slot (a lead chart from
    // the play-by-play with its lead changes and 10-0 runs, and sdv-db's game_flow totals: time leading, runs, droughts,
    // stops, kills, game control). The season board is the leaderboards' Teams board (BB-G8). Off: no read and the game
    // page is today's.
    'bball-game-flow': 'preview',
    // BB-G18's pregame projection: on /<league>/game/[id] before tip, a Projection card (the favourite, the expected margin
    // and its win chance) read as published from the game's {lg}.rated_priors row (sdv-py#1193, sdv-db#229; the pros' rated
    // prior, the wp_prior_* columns, sdv-db#236); no card when the row is missing or its prediction is null. The bracketology bracket keeps its bid chances. Off: no read, and the
    // pregame page is today's, byte for byte.
    'bball-pregame-projection': 'preview',
    // BB-G2's garbage-time toggle on /<league>/game/[id] for a final, beside the Impact box (so only with 'bball-impact-box'
    // on too): `?garbage=out` re-shows the four factors, the pros' team box rows and the Impact box from the game's
    // possession log without the producer's garbage-time possessions (BB-D7's is_garbage_time; bigballR's in college).
    // No toggle when the log has no flag (a release from before BB-D7) or no garbage time. Off: no read, `?garbage=` is
    // ignored, and the game page is today's, byte for byte.
    'bball-garbage-time': 'preview',
    // BB-G40's play-by-play controls on /<league>/game/[id]: filters (event type, team, period, player, big WP swings only),
    // a points column and WPA beside home WP, and a sort toggle kept in `?order=` (newest first while live, oldest first
    // otherwise). Off: `?order=` is ignored and the plays table is today's, byte for byte.
    'bball-pbp-controls': 'preview',
    // BB-G35's Leaders panel on /<league>/game/[id], live or final: each side's leader by category (from the box), the
    // assist web (who assisted whom, from the play-by-play's assister on made shots; assisted and unassisted points by
    // zone) and, for a final, the players over and under their season scoring average (player_season_stats). Off: no
    // read, no panel, and the game page is today's, byte for byte.
    'bball-game-leaders': 'preview',
    // BB-G39's shooting signature and FG% distance bars beside each team's shot chart on /<league>/game/[id] for a final:
    // the game's shots by distance against the season's league curve (sdv-db's shot_league_context, BB-D1), linked to the
    // shot chart (hover or click a distance and the shots outside it fade). Off: no read and the game page is today's.
    'bball-game-shooting': 'preview',
    // BB-G38's shot filters on /<league>/game/[id], live or final: one bar over both teams' shot charts (team, player,
    // period, made/missed, zone, shot type, the pros' shot move, assisted/unassisted makes, and for a final with sdv-db's
    // game_stints, BB-D32, shots while a chosen player was on or off the floor), kept in the URL (`?shot_*=`), with the
    // filtered set's FG line; with 'bball-game-shooting' the signature and distance bars follow the team and shooter menus
    // only (a chosen player's whole game). Off: no read and the game page is today's, byte for byte.
    'bball-shot-filters': 'preview',
    // BB-G36's shift chart on a final's /<league>/game/[id]: a row per player, a bar per stint on the floor coloured by its
    // +/- with its clock, score and possessions on hover (sdv-db's game_stints, BB-D32); `?shift_on=<ESPN ids>` highlights a
    // unit and its shared minutes (BB-G37's link). Off: no read and the game page is today's.
    'bball-shift-chart': 'preview',
    // BB-G41's Latest strip on /<league>/game/[id] for a live game only (in progress, halftime, end of a period): the
    // last five plays newest first with their WP change, beside a half court drawing the last few located shots with
    // the older ones faded. No read: it is the page's own plays, and while live a script refetches the page every 30 s to
    // swap the strip in, stopping at the final. Off, or a final: the game page is today's, byte for byte.
    'bball-latest-strip': 'preview',
    // BB-G32's team stats grid on /<league>/game/[id], live or final: the four factors and the team box in one panel, two
    // columns at lg; the better side tinted with the gap printed, sdv-py's counted possessions (BB-D31, the processor
    // only) beside the box estimate, each team's season rates under its game's (sdv-db team_season_rates, split all) and
    // the four-factor point accounting against that season's league average. Off: no read, the game page is today's,
    // byte for byte. `?garbage=out` keeps BB-G2's split tables.
    'bball-team-grid': 'preview',
    // BB-G33's possession factors on /<league>/game/[id], live or final: one panel of sdv-py's BB-D31 team splits for both
    // teams (situations with possessions, share and PPP; shot zones with corner vs above-the-break threes and eFG%; live vs
    // dead-ball turnovers and the points off each, shot mix, bench, leads, runs), the better side tinted. The splits come with
    // the processor payload, so no read; a Data API final has no splits until {lg}.game_team_splits is published. BB-D40's
    // expected points (situation and zone points over expected, zone xPPP, expected TS% and DRtg) come with the processor
    // payload too (priced against the league's shot cells, python/shot_cells.py); a Data API final reads one
    // {lg}.game_team_expected row a team. A season not built, or no cells, hides the expected columns with a note. Off: no
    // read, the game page is today's, byte for byte. Hidden beside `?garbage=out`.
    'bball-situational-box': 'preview',
    // BB-G34's player box views on /<league>/game/[id], live or final: Basic / Advanced / Shooting / Vs average, each cell
    // shaded against everyone who played. Advanced's possession columns and Shooting come from sdv-py's BB-D31 player
    // splits (the processor only); Vs average reads sdv-db player_season_stats. Also the box's visual fixes (no wrapped
    // made-attempted cells, a visible bench rule, short names on phones, the teams stacked rather than overflowing two
    // up). Off: no read, the game page is today's, byte for byte.
    'bball-player-box-views': 'preview',
    // BB-G37's in-game lineups inside the game page's Impact box (so only with 'bball-impact-box' on too): every 1- to 5-man
    // unit with a size selector and a small-sample toggle, each player's on/off, and an on/off picker that splits the game by
    // up to five players on or off (sdv-db game_units / game_on_off, BB-D32). Off: no read and the Impact box is BB-G1's.
    'bball-ingame-lineups': 'preview',
    // BB-G26's EPV box: on /<league>/game/[id] for a final from 2021-22 on, each side's EPV added with the ball and allowed
    // and each player's EPV added on their own events and on-court EPV +/- (sdv-db's epv_player_games / epv_team_games,
    // BB-D24). All four leagues (BB-G46 added the WNBA and college). Off: no read and the game page is today's, byte for byte.
    'bball-epv': 'preview',
    // BB-G42's Game info on /<league>/game/[id], pregame, live and final: the officiating crew with each official's season
    // profile (official_seasons, BB-D34) against the league's games-weighted average, and availability: the pros' injury
    // report (ESPN's, pregame and live; the day's espn_injuries snapshot for a final) and the box's DNPs with their reasons.
    // Off: no read, and the pregame and game pages are today's.
    'bball-game-info': 'preview',
    // BB-G44's player props panel on /<league>/game/[id] for a final or live nba/wnba/mbb game (women's college has no
    // props upstream: no read, no panel): each player's closing line per stat with the no-vig over probability (sdv-db's
    // player_props, BB-D33), beside the box score's count, O / U after the final and progress toward the line live. No
    // panel when the game has no matched lines. Off: no read and the game page is today's, byte for byte. A Pro panel
    // (BBALL_PRO_FLAGS, owner 2026-12-11): on, it still renders and reads only for a viewer whose entitlement opens /pro/odds,
    // or a signed-in admin.
    'bball-props': 'preview',
    // BB-G43's Lines and markets on /<league>/game/[id], pregame, live and final: the game's open and close spread, total
    // and moneylines with the no-vig market win % (sdv-db game_lines, BB-D33) side by side with ours (the game's rated_priors
    // row, BB-G18's number, #459); a final's cover,
    // total and upset; a live game's "at this pace" projection against the line. A game with no row (the current season is
    // mostly unmapped) gets no panel. Off: no read, and the pregame and game pages are today's. A Pro panel (BBALL_PRO_FLAGS,
    // owner 2026-12-11): on, it still renders and reads, ours included, only for a viewer whose entitlement opens /pro/odds
    // or a signed-in admin;
    // our win chance stays free on BB-G18's pregame card ('bball-pregame-projection').
    'bball-lines': 'preview',
    // BB-G45's WP lenses and game-flow extras on /<league>/game/[id]: the WP chart switches between our model, a score-and-clock
    // model (prior 0.5) and a market-anchored one (closing-line prior), both sdv-db play_wp variants (sdv-db #217) read for a
    // final, each lens shown only when it covers every play; a margin line under the WP line (hover reads a moment, click pins
    // it, drag reads a stretch); and under the chart the 8-0 runs, the longest drought, the last 5:00, each side's peak WP,
    // the largest swing and the winner's lowest WP. Off: no read, and the game page is today's, byte for byte.
    'bball-wp-lenses': 'preview',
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
    // is public, so preview renders keep main's bytes. Off: both paths are the site's 404.
    'champions': 'preview',
    // The Form page (S1, owner 2026-12-15): /year/<y>/form, /form and the /nfl twins rank players by EPA/play or success
    // rate over their last 50 to 300 dropbacks, carries or targets, and offenses over their last 150 or 300 plays, as
    // Hottest, Most Improved (then the biggest drops) or Coldest, against the window before, their form entering the season
    // or their career. Every value is the producer's (rolling_windows, full windows only); a change within one standard
    // error is gray (utils/form.ts). Gated in middleware (isFormPath). The Leaderboards menu lists the page and the sitemap
    // carries it only once the flag is public, so preview renders keep main's bytes. Off: every path is the site's 404.
    'form': 'preview',
    // League small multiples (S11): /charts/league and /nfl/charts/league draw every team in a conference
    // (or an NFL division) as a small EPA/play-by-week chart, offense, defense or net, all on one scale, and a press enlarges
    // one, on offense and defense against the median of the conference's teams. Every value is the producer's (team_opponent_splits, the defense being the
    // opponent's row of the same game; utils/multiples.ts). Gated in middleware (isMultiplesPath). The Charts menu lists the
    // page and the sitemap carries it only once the flag is public, so preview renders keep main's bytes. Off: both paths are
    // the site's 404. On promotion: purge both paths, whose public 404s are cached.
    'league-multiples': 'preview',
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
    // the matchup builder are unchanged. Off: no table and no read.
    'pregame-talent': 'preview',
    // Model ratings in the college matchup view (S18, owner 2026-12-15): a game's pregame page and the Matchup Builder add
    // each team's ESPN FPI with its rank and the day it is from, and its preseason projected wins in the seasons that have
    // them. The Data API's cfb.fpi_weekly and cfb.recruiting_proj (2016 to 2025), one read of each per team-season
    // (routes/pregameModels.ts). A pregame page shows the newest FPI from before its kickoff; the builder, which compares
    // whole seasons, each season's newest (utils/pregameModels.ts pickSnapshot). FPI is ESPN's number and free to everyone
    // (owner 2026-12-16); the projected wins are ours and Plus once 'gop-plus' is on: a reader without Plus gets the Plus card
    // in their place, where the season has them (routes/pregameModels.ts readProjectedWins). The NFL is unchanged. Off: no table
    // and no read.
    // The entitlement is read on the builder only (utils/plus.ts isMatchupBuilderPath). Before cfb.recruiting_proj publishes a
    // season with games to play (2026 or later), the pregame page needs the same without taking finals off their year-long
    // cache; until then a subscriber there would get the shared copy, with the Plus card.
    // Promotion: the page a signed-out reader gets is public and cached as today, FPI included. Turned on with or after
    // 'gop-plus', there is nothing to purge. Turned on before it, the pages cached until then carry the projected wins free
    // (the builder's for a day, a pregame page's for 6 hours), so purge PAGE_CACHE_TAG once 'gop-plus' is on.
    'pregame-models': 'preview',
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
    'cfb-situational': 'preview',
    'cfb-fourth-downs': 'preview',
    // The college season board on the Plus fourth-down history (/plus/fourth-downs before a team is picked): every FBS
    // team's go rate, agreement with the bot and win probability left, as the NFL view has ('nfl-fourth-down'), from
    // cfb.team_tendencies. Off: the college page asks for a team, as today.
    'cfb-plus-fourth-downs': 'preview',
    // SEO for the Plus-gated boards (owner, 2026-12-11: plan option B): once 'gop-plus' is on, a reader without Plus on a
    // Plus team board, an all-time board or a Usage board gets the page with its first PLUS_TEASER_ROWS rows and the Plus card in place
    // of the rest (utils/plus.ts plusTeaserPage, components/plus/PlusTeaser.astro), marked isAccessibleForFree: false,
    // instead of the 302 to /pricing#plus, and the sitemap keeps those URLs. Off: the 302 as before, and nothing renders
    // differently. It changes nothing while 'gop-plus' is off.
    'plus-teasers': 'preview',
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
    // under 16 air yards). Off: no read, and the page is today's.
    'nfl-pass-direction': 'preview',
    // S2 (NM-0151): the player page's Passing Direction panel, the team page's table (components/team/PassDirectionTable.astro)
    // over one passer's attempts that season (passer_player_id), no side select. Read only for a season he has a passing
    // row in, from the league's first charted season (utils/passDirection.ts). Off: no read, and the page is today's. A Plus
    // section once 'gop-plus' is on (owner 2026-12-12 ~17:55 ET, "Plus with teaser"): a reader without Plus gets the panel's
    // header and the Plus card (utils/plus.ts passDirectionLocked); the middleware reads the entitlement on player pages.
    // Promoting this before 'gop-plus' (or with it): the player pages cached free carry the splits, so purge PAGE_CACHE_TAG
    // once 'gop-plus' is on, as for the college team pages above.
    'player-pass-direction': 'preview',
    // ACC-2026-0364: the NFL player page's Value block on a season view (components/player/PlayerValue.astro): his season
    // WAR and its air-yards, yards-after-catch and rushing parts from sdv-db nfl.player_war (resources/playerWar.ts
    // retrieveNflPlayerWar, by his gsis id), with the 95% interval when the release resampled drives. Off: no read, no
    // sections.war key, and the page is today's.
    'nfl-player-war': 'preview',
    // TFD-13 (ACC-2026-0298): the player page's Player Profile panel, season view only (components/player/PlayerProfile.astro):
    // his rushing profile (line / second-level / open-field carry shares, stuff rate, EPA per carry within one score and
    // otherwise) off the season rushing row the page already reads, and his target and share-of-team rows off one
    // usage_players read (routes/player.ts, from USAGE_FIRST_SEASON). Its aDOT row (CFB only) and red-zone share row wait on the
    // producer's `adot` and `team_rz_touches` columns and are left out until a republish carries them. Off: no read, and the
    // page is today's.
    'player-profile-tiles': 'preview',
    // ACC-2026-0361: the NFL team-season page's Schedule panel, the college 'cfb-projected-schedule' panel with the NFL
    // pregame page's projection (NFL_PREGAME_PREDICTION: a slope per games played, none until both teams have 4) and
    // expected wins = the sum of the win probabilities; no projected score. Needs 'nfl-pregame-projection' too. Off: no
    // read, and the page is today's.
    'nfl-projected-schedule': 'preview',
    // ACC-2026-0361: the NFL scoreboard's sort row and "red zone now" strip (the college 'slate-sorts': live first,
    // closest projected margin, closest win %, game quality) from the NFL pregame projection on this season's ratings.
    // Needs 'nfl-pregame-projection' too. Off: no ratings read, and the scoreboard is today's.
    'nfl-slate-sorts': 'preview',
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
    // The About page (/about): who builds the site, with each person's bio. All three bios are in;
    // promote to 'on' (the owner's call) to publish the URL and the footer link.
    'about-page': 'preview',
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
    // Game-page header links: the team names in the h1 go to /team/<id>, and the
    // Back button goes to the game's own week. Links on text the page already
    // shows, no new element. Read in GameHeader.astro, which both game-page
    // twins and the pregame page import.
    'game-links': 'on',
    // One team-colour decision per game (utils/misc.ts pickGameColors), a pair
    // per theme, handed to every chart on the game page (WP, EP, drive charts,
    // Deserved Win %) and the matchup radar. Off: each chart keeps its own
    // legacy colours.
    'game-colours': 'on',
    // NFL game colours that read as the team (ACC-2026-0378): Denver's charts lead with its orange, Philadelphia's
    // second colour is kelly green instead of black, and two dark colours must sit further apart (ΔE2000 30, not 20),
    // so a midnight-green-vs-navy or -black game separates. NFL game, pregame and matchup pages and the live
    // ball-spot strip (utils/misc.ts pickNflGameColors); CFB is unchanged. Off: today's pickGameColors.
    'nfl-team-colors': 'preview',
    // The Five Factors panel on the season team page (/year/N/team/<id> and the
    // /nfl twin), under Profile. Only this path adds the factor columns to the
    // team_summaries `select`, so for every other viewer the request, its cache
    // key and the page are exactly what they are today. Promote to 'on' once the
    // table has been reviewed on production data.
    'five-factors': 'on',
    // The header search box (components/search/SiteSearch.svelte) and the
    // GET /api/search proxy it calls, which 404s for every other viewer. Hits
    // into a gated namespace are dropped per viewer: players while
    // 'player-pages' is off, NFL rows while 'nfl' is off. Prerendered pages
    // (glossary, changelog) resolve the flag at build time, so
    // they show no box while this is 'preview'.
    'site-search': 'on',
    // The data-status table in /data-sources' Freshness section: when each season surface
    // last refreshed (its table's /v1/meta stamp, the one that stamps and keys the surface
    // itself; utils/freshness.ts STATUS_SURFACES), plus one "Live from ESPN" row. The page is
    // SSR for this (5 min edge cache); off, its HTML is unchanged and it reads nothing.
    'data-status': 'on',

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
    // The Record panel on the season team page (/year/N/team/<id> and the /nfl
    // twin): the team's record split by home/away/neutral, conference (division
    // in the NFL), one-score games, vs FBS and vs ranked. It pivots the schedule
    // rows the page already reads for the TeamCard, so no request changes.
    // Promote to 'on' once the table has been reviewed on production data.
    'team-record-splits': 'on',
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
    // σ of per-game EPA/play, linear 10th / 90th percentiles, boom / bust past one σ, null under 3 games). Off: today's boards.
    'nfl-leaderboard-consistency': 'preview',
    // N10 (parity Q3, "also add the division filter"): an All NFL / AFC / NFC / division select on the NFL season and week
    // player boards, read from ?conference=<slug> as the college filter is (utils/conferenceFilter.ts: a division option
    // filters the rows' `division` column), each row's conference and division in that season. Off: the parameter is not
    // read on the NFL and the boards and their reads are today's.
    'nfl-leaderboard-division-filter': 'preview',
    // Leaderboards v2 (roadmap S5 + S5.7, owner 2026-12-15) on the football season boards, both leagues. The team boards
    // read from team_summaries open with an "FBS Avg" / "NFL Avg" row (the producer's league_averages mean); on the
    // offensive, defensive and net boards a value on the worse side of it is muted and left unshaded; a Plays column
    // carries the producer's sample behind the sorted column where it publishes one (`<metric>_n`). The player season
    // boards get the average row, muted rate cells and a Qualified / All Players select (?qualified=all lists the
    // non-qualifiers by volume under a divider, unranked). "Chart This" opens the chart builder on the sorted metric
    // (offense vs defense from a team board; Players mode from a player board, with 'chart-builder-players'), and the NFL
    // team boards get the All NFL / AFC / NFC / division select. Off: none of it is read or rendered.
    'leaderboards-v2': 'preview',
    // TFD-3: the CFB scoreboard gets a sort row (live first, the default; closest projected margin; closest win %,
    // live for games in progress; a game-quality index, from current ratings) and a "red zone now" row of the games in progress with
    // the ball inside the 20 (utils/slateSort.ts, components/schedule/SchedulePage.astro). CFB only until the NFL has a
    // projection fit. Off: `?sort=` is never read and the scoreboard is unchanged.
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
    'game-drive-summary': 'preview',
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
    // Metric help above the title: the leaderboard "?" moves to its own centred line above the column
    // title (both team and player boards), so the titles share one baseline in the bottom-aligned header.
    // Off: the "?" sits after the title, as today.
    'metric-help-above': 'on',
    // Game on Paper Pro: /pro/** (the paid player profiles, portal board and their
    // files), /pricing, the "Pro profile" link on the free player page and the
    // header's Pro entry. Gated in middleware like 'nfl': without the preview cookie
    // every one of those paths is the site's 404. Behind the flag, /pro/** also
    // needs a live entitlement (utils/pro.ts, resources/pro.ts) except login,
    // auth, logout and methodology. Promote to 'on' at launch.
    'pro': 'preview',
    // The Pro odds board (/pro/odds, ACC-2026-0066): every book's moneyline per upcoming game, its hold and no-vig fair %,
    // the consensus and the best price per side, read from gop-pro odds.py's pro/odds/odds.json. Inside 'pro' (and its
    // entitlement); off, the page is the site's 404 and ProNav has no Odds link. Promote once reviewed.
    'pro-odds': 'preview',
    // The team page's lineup shot chart (BB-G52) on /<league>/team/[id], inside each league's flag: the team's offense or
    // defense season shots with up to five of its players on or off the floor, by square or zone against the league (sdv-db's
    // shot_lineups, filtered in the route). Off: no read and the team page is today's, byte for byte.
    'bball-lineup-shotchart': 'preview',
    // /for/agents: a guided tour of the free player and team pages with talking points for a player's
    // representatives (the TBA call). Links follow ?player=&season=&team=. No reads, no header link.
    'agent-demo': 'preview',
    // The NBA Cup (BB-G30): /nba/cup inside 'nba', linked from /nba/standings and, in the Cup window (November and
    // December, utils/nbaCup.ts isCupWindow), from the NBA Header. sdv-db's daily Cup
    // snapshots (cup_standings, cup_sims): the six groups in the Cup's tiebreak order, the wild-card race, the knockout
    // on the CFP page's bracket component and the odds to advance and win. Off: the page is the site's 404, and the
    // standings page and the Header have no link.
    'bball-nba-cup': 'preview',
    // Rolling leaders' improvers and decliners (BB-G11): a "Most declined" board beside "Most improved" on /<league>/leaders
    // (nba, wnba, mbb, wbb), the same change (window eFG% minus the season eFG%) ranked from the largest drop, and the
    // change's definition on the page. Off: the boards, the island's props and the page are today's.
    'bball-rolling-movers': 'preview',
    // Nearby ranks on the basketball team pages (BB-G12, football's 'rank-neighbors'), inside each league's flag: for each
    // of twelve measures, the teams ranked within five places, the page's own row marked, by team_strength's ranks (all four
    // leagues). Player lists wait for a producer-ranked player table with a minimum. Off: no read, the page is today's.
    'bball-rank-neighbors': 'preview',
    // Head-coach boards (BB-G9): /nba/coaches and /wnba/coaches and their Header entry, inside each league's flag.
    // Football's coach boards on sdv-db's coach_seasons / coach_careers: Career or a season, Ratings or Four Factors,
    // the producer's ranks and percentiles, with the partial-coverage notice. College has its own flag, next.
    // Off: the pages are the site's 404 and the Header is today's.
    'bball-coaches': 'preview',
    // The same boards for college (NM-0408): /mbb/coaches and /wbb/coaches and their Header entry, inside each league's
    // flag, on sdv-db's mbb / wbb coach_seasons / coach_careers (the stats.ncaa.org coach cards, 2014 on). The card names
    // one head coach per team-season, credited with every game of it, postseason included. Off: the pages are the site's
    // 404 and the Header is today's.
    'bball-college-coaches': 'preview',
    // League shot charts (BB-G16): /<league>/shots for the NBA, WNBA, MBB and WBB, every team's square chart as small
    // multiples, coloured against sdv-db's exact league squares (shot_league_context kind='square', #191). College shows one
    // conference at a time. Linked from /<league>/teams (no Header entry). Off: the page is the site's 404 and the teams
    // index has no link.
    'bball-league-shots': 'preview',
    // The basketball leaderboards (BB-G8): /<league>/leaderboards inside each league's flag, with the Impact, Teams and
    // Lineups boards; basis, qualified and Values/Percentiles selects; the NBA Impact board's Season vs Current view adds
    // current_impact (BB-D39). sdv-db's player_impact / ncaa_rapm, team_season_rates,
    // team_strength, team_season_flow and lineup_seasons: every value, rank and percentile is the producer's. Off: the page
    // is the site's 404, and no other page links to it.
    'bball-leaderboards-v2': 'preview',
    // BB-G27's boards inside 'bball-leaderboards-v2': "Wins Above Replacement" (WAR and VORP from sdv-db's player_war, BB-D26;
    // WAR always with its 90% interval) and "Shot Making" (points over expected, shot_quality_season, BB-D9); the impact board keeps
    // player_impact's WAR. Off: the board select and every board are today's, byte for byte.
    'bball-war-boards': 'preview',
    // ACC-2026-0389, inside 'bball-leaderboards-v2': a conference select on the college boards (/mbb/leaderboards and
    // /wbb/leaderboards, every board), the scatter's conference list (basketball/dashboards.ts). `?conference=<slug>` keeps
    // that conference's teams' rows: the ESPN team id the Teams, WAR, Shot Making and Lineups rows carry, and for the Impact
    // board each player's team from the season's ncaa_player_crosswalk. A chosen conference reads up to 10,000 rows
    // (CLASS_CAP) instead of the 500 most used, and the caption names the cap; ranks, percentiles and shading stay the producer's among every D-I row, and the page says so.
    // Off: no read and the boards are today's, byte for byte.
    'bball-leaderboards-conference': 'preview',
    // The scatter's impact and team views (BB-G10) on /nba/scatter and /wnba/scatter, inside each league's flag: the player
    // view adds player_impact's RAPM and SPM families (O- and D-RAPM, never the offset o_adj_rapm / d_adj_rapm) to the shooting
    // axes and opens on O-RAPM against D-RAPM with the median crosshair; `?view=teams` plots team_strength's ratings
    // and four factors. A season with nothing on the impact axes yet (no rows, or nobody at the possessions bar early in the
    // season) opens on the shooting axes with a note saying which (routes/basketball/scatter.ts ImpactUnrated). Off: no read
    // and the scatter page is today's, byte for byte. College has its own flag, next.
    'bball-impact-scatter': 'preview',
    // BB-G10's views on /mbb/scatter and /wbb/scatter (ACC-2026-0366), inside each league's flag: the player view adds
    // ncaa_rapm's league-wide O-, D- and net RAPM (joined to the page's ESPN ids through ncaa_player_crosswalk, season by
    // season) to the shooting axes and opens on O-RAPM against D-RAPM; `?view=teams` plots team_strength's ratings and four
    // factors. Both keep the conference filter. College has no SPM, so its impact axes are RAPM's three; a season with none
    // yet opens on the shooting axes with a note, as the pros' do. Off: no read and the scatter page is today's, byte for byte.
    'bball-college-impact-scatter': 'preview',
    // ACC-2026-0374 (BB-G64), inside 'bball-college-impact-scatter': the college team view of one conference
    // (/mbb/scatter?view=teams&conference=sec) gets a medians select, the conference's own medians (the default) or every
    // D-I team's (`?medians=di`, each metric's median over the season's rated teams, the plot widened to show them). All
    // D-I has no select. Off: the crosshair is the plotted teams' medians and the page is today's, byte for byte.
    'bball-scatter-conference-medians': 'preview',
    // ACC-2026-0383, inside 'bball-college-impact-scatter': the college team view's Faces mode draws each team's whole logo,
    // unclipped, as football's scatters do, while the logos would cover at most a fifth of the plot (nba/charts/scatterChart.ts
    // logosUncrowded: every conference; All D-I keeps the crop while more than ~107 teams are rated), the dark-mode file in dark mode; crowded, the circle crop stays.
    // Off: the circle crop everywhere and the page is today's, byte for byte.
    'bball-scatter-full-logos': 'preview',
    // The football game page's Team Stats panel gets a traditional "Box Score" table (first downs,
    // total / pass / rush yards, C/ATT, 3rd and 4th down, penalties, turnovers, possession) read from
    // ESPN's box (utils/officialBox.ts officialTeamBox), full game only. Off: the panel is unchanged.
    // The player lines' ESPN counts are a fix and are not behind this flag.
    'official-team-box': 'on',
    // G16: the game page's Team Stats panel gets an All / Non-garbage toggle beside "Show only" (full game, college games
    // with garbage time: the processor's advBoxScoreNonGarbage, sportsdataverse-py's flag_garbage_time margins), and its
    // Overall box gets a Def Run Stop Rate row (its Power Success Rate row was dropped 2026-12-13, Jack: almost always 0%
    // or 100%). Off: the island's props and the panel are today's.
    'non-garbage-stats': 'on',
    // G18: under the linescore in Scoring Plays, each team's EPA by quarter (components/game/metrics/QuarterEpa.astro,
    // utils/quarterEpa.ts), final games only, and only when the game's net EPA lands within two touchdowns of the final
    // margin and no snap is missing its EPA. Off: the panel is the linescore and the plays, as today.
    'quarter-epa': 'on',
    // G1 (owner 2026-12-15): the game page's Team Stats panel gets a View select, Tables or By period. By period is one
    // table of every window at once (Q1-Q4, OT when played, both halves, the game) for eight team metrics, each cell
    // shaded by the team's margin over its opponent in that window, never by a season percentile (utils/periodMatrix.ts).
    // Final and live games; a payload with no quarter window gets neither. Off: the panel is as today.
    'quarter-heat-matrix': 'preview',
    // G17: a "Fourth Down Decisions" panel under Team Stats, one row per team: the fourth downs the play rows'
    // Fourth Down Bot cards grade, how many agreed with the bot and the win probability lost on the rest
    // (components/game/metrics/DecisionSummary.astro, utils/fourthDown.ts). Off: no panel, no nav entry.
    'decision-summary': 'on',
    // G19: that panel leaves out the near-ties, the fourth downs where the bot's pick was less than 1 point of WP
    // ahead of the next-best option (utils/fourthDown.ts NEAR_TIE_WP_POINTS), and counts them in a muted "Within 1%"
    // column, with a caption sentence saying so. Off: the panel counts every decision, as today.
    'decision-near-ties': 'on',
    // Game on Paper Plus, the consumer tier (utils/plus.ts, resources/plus.ts): /plus/** (the subscriber page, the
    // game page's CSV exports, the saved-teams API and the fourth-down decision history), the Plus card on /pricing,
    // the game header's "Download CSV" line, and "My teams" on the CFB and NFL scoreboards (localStorage, synced to KV
    // for a subscriber). A `plus` entitlement row is written from /admin like Pro's and signs in through /pro/login;
    // every Pro tier includes Plus, and a Plus row opens nothing under /pro. Gated in middleware like 'pro': off,
    // /plus/** is the site's 404, the admin form has no `plus` tier and every page is today's. On, Plus also gates
    // some public pages (utils/plus.ts isPlusGatedPage: the Drive Efficiency, Deserved Wins and Position Defense team
    // boards, the college and NFL Turnover Luck boards and the NFL Situational board, the stat search, the all-time boards, and chart builder URLs plotting an advanced efficiency stat or players):
    // no entitlement goes to the Plus card on /pricing, and those
    // pages leave Workers Caching and the sitemap. The gate needs no purge: once on, gated pages bypass Workers Caching
    // (cacheKey.ts skipsCache), so a free copy cached before the flip is never served. It holds once the rollout reaches
    // 100%; isolates still on the old version keep serving free copies until then. Then purge PAGE_CACHE_TAG once at 100%
    // (required): cached free pages pick up the Plus entry points (the CSV line, "My teams", the builder's Plus marker),
    // and no free page cached before the flip that isn't gated itself (a builder URL from before #726) outlives it; the
    // basketball player, compare and leaderboards pages cached with the full depth layer drop it (Impact turns BPM alone, #747, NM-0374), and the
    // changelog gains the basketball Plus note (ContentPage.astro plusBasketball; also purge after a basketball league or part flag changes). Rolling
    // back to 'preview' needs the same purge: cached free compare and player pages link to /pricing#plus, which 'pro' in
    // preview closes to the public.
    'gop-plus': 'preview',
    // The gold GP+ shield (Jack's pick, S3 of the gold-badge mockups, 2026-12-13) as the Header logo, on every page, for a
    // browser signed into Plus. A render for a Plus viewer draws it outright; any other render, which may be cached for
    // everyone, draws the blue shield and a few bytes of inline script that swap in the gold one before the first paint
    // when the browser holds the Plus hint (localStorage gop:plus, kept current by Plus renders, /account and sign-out:
    // utils/plusLogo.ts). A Pro tier counts (it includes Plus). The server-drawn shield and the hint it keeps need 'gop-plus'
    // on for the request too: without it every viewer gets the same page (the swap script). Off: the Header is byte for byte today's. Promoting it changes every page's Header: after that
    // deploy, purge with tags=league-flip, or cached pages keep the blue shield with no swap until they expire.
    'plus-gold-logo': 'preview',
    // The model prediction tracker: /predictions (college football) and /nfl, /nba, /wnba, /mbb, /wbb/predictions, each
    // league's pregame projection as its pregame page shows it (football: Net Adj EPA/play margin and win probability,
    // GameEssentials; basketball: the pregame card's rated_priors numbers) for every scheduled game, recorded before kickoff
    // by a 30-minute cron snapshot (resources/predictions.ts, worker.ts) and scored once final: accuracy, Brier score,
    // margin error and a calibration chart by season and week (basketball: month). A league whose pregame number is behind
    // a flag that is off ('nfl-pregame-projection', 'bball-pregame-projection') records nothing. The snapshot runs while this is 'preview' too, so the page has data when it
    // is promoted; it writes only KV keys under pred:v1:. Nothing is backfilled, so tracking starts from the deploy.
    // The Header's Tools menu links it. Off: the snapshot does not run, the page is the site's 404 and Tools has no link.
    'prediction-tracker': 'preview',
    // The team's "Send feedback" button (components/FeedbackButton.astro, in the Footer every page shell renders) and
    // its endpoint, POST /admin/api/feedback, which posts each report to the #gop-inbox Discord forum
    // (utils/feedback.ts). Admin-only on top of the flag: the button renders only for a request the middleware
    // authenticated with the gop_admin cookie, and that render is never cached (withPreviewCacheGuard), so no public
    // page carries it whatever this says. 'on' still means admins only. Off: no button, and the endpoint answers 404.
    'feedback-inbox': 'on',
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
    // The glossary's search box, and with two sports on the page (a basketball league public) its All / Football /
    // Basketball chips, plus the Header's and Footer's link opening it filtered to the league's sport
    // (components/glossary/GlossaryFilter.astro, utils/glossaryNav.ts). The page prerenders, so it follows the flag's
    // build-time state. Off: no search, no chips, and the Header and Footer link to the plain /glossary.
    'glossary-filter': 'on',
    // The basketball leagues' copies of the pages the site shares (/nba/glossary, /wnba/about, /mbb/pricing,
    // /wbb/data-sources, /nba/changelog; utils/sitePages.ts, pages/[league]/): the Header, Footer and Plus links keep a
    // basketball reader under their league's header, as the NFL's copies do. Off: the copies are the site's 404 and the
    // links go to the college pages, as before (ACC-2026-0390).
    'bball-site-pages': 'preview',
    // The NFL's copy of /pricing (/nfl/pricing, ACC-2026-0390): on, the NFL's Plus links and the Plus gate send an NFL
    // reader there, under the NFL header. Off: /nfl/pricing is the site's 404 and those links go to /pricing. The
    // owner held the pricing pages back (2026-12-14); the NFL's glossary and about copies are live.
    'nfl-site-pricing': 'preview',
    // The basketball leaderboards' metric help: a "?" beside each column the glossary defines, opening the entry in a
    // popover on tap, as the football boards' 'metric-help' does (utils/metricHelp.ts BASKETBALL_METRIC_GLOSSARY_TERMS,
    // components/routes/BasketballLeaderboardsRoute.astro). Off: the boards are unchanged.
    'bball-metric-help': 'preview',
    // The football game page's target share tree: under each team's usage table, a radial chart of its targets
    // (position group inside, receiver outside, arcs sized by share) and a target concentration (HHI) pill, drawn
    // from the processor's player_usage + team_usage rows (components/game/metrics/TargetTree.astro,
    // utils/targetTree.ts), and its glossary entry. Off: the player sections are unchanged.
    'target-tree': 'on',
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
    // ACC-2026-0153 (on; owner 2026-12-05): a team logo or player headshot that fails to load (a broken-image icon or a gap today), a TBD
    // playoff slot and ESPN's generic art (default-team-logo, nophoto) show the site's own grey art: a shield for a
    // team, a silhouette for a player (public/assets/img/fallback/). One inline script from the Footer
    // (utils/imageFallback.inline.js: capture-phase error/load listeners, a sweep, a check of DarkModeLogos'
    // content: url() logos), plus the scoreboard's TBD rows, the headshot fallbacks and the win probability chart's
    // logos. Off: no script, and every page's markup is byte-for-byte the pre-flag page's
    // (test/imageFallback.render.test.ts); client chunks that import utils/league.ts change hash, not behaviour.
    'image-fallback': 'on',
    // NM-0385 phase 0: Game on Paper as an installable app. The head links public/app.webmanifest (standalone, theme
    // color, shortcuts, maskable icons) in place of site.webmanifest, and the Footer (components/PwaInstall.astro)
    // registers public/sw.js and shows an install line when there is something to offer: the browser's install prompt,
    // or the Add to Home Screen steps on iOS. The worker is network first for pages, so a live page is never served
    // from it; it keeps a copy only of a page the middleware marks X-GOP-Offline (utils/pwa.ts: a settled final, its
    // cache still a final's full year, never an admin, Plus or Pro render), plus the hashed static files, and shows
    // public/offline.html for any other page when the network is gone. It never touches /account, /billing, /pro,
    // /plus, /admin or /api. Off: no header, the old manifest link and no Footer line, byte-for-byte
    // (test/pwa.render.test.ts). A browser that registered the worker keeps it after a demotion (harmless: network first).
    // An admin session (the gop_admin cookie is Path=/) makes every render per viewer, so to see a final kept offline,
    // sign out of /admin and use the preview link. Promoting or demoting it changes every page's head and Footer: after
    // that deploy is out, run purge-game-cache with tags=league-flip, or cached pages keep the markup they were rendered with.
    'pwa': 'preview',
    // Final-score alerts (NM-0385 Phase 1): a bell beside Share and Watch on a football game that has not finished asks
    // for notifications and follows the game, and the cron pushes the final score once it is in. Needs 'pwa' on too (the
    // push arrives through its service worker).
    // Off until the owner sets it up, in steps: no bell, a 503 from /api/push and no sends while the secrets VAPID_PUBLIC_KEY
    // and VAPID_PRIVATE_KEY are unset (scripts/vapid-keys.mjs makes the pair); with them set a viewer can follow a game,
    // and nothing is sent until WEB_PUSH_SEND is "1", the go-live switch (utils/webPush.ts pushSendingOn). VAPID_SUBJECT
    // (a mailto: or https: contact for the push services) is optional. A follow is a KV key in ESPN_API_CACHE
    // (push:watch:*), deleted once its push is accepted or its subscription is gone, and expiring two days after kickoff.
    'web-push': 'preview',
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
    'lean-game-html': 'preview',
    // Phone LCP step 3 (ClaudeCowork specs/2026-12-05-gop-render-blocking-css-design.md): on a football game that is not live, the Win
    // Probability heading, the no-odds note and the GEI / odds / Download Chart line render with the page
    // (components/game/WinProbabilityHead.astro) instead of inside the client:only chart, so that line, the phone LCP
    // element, paints with the page instead of after the chart's script. The chart gets staticHead and leaves them
    // out. Same markup and colours as the chart's (utils/geiRamp.ts is shared). A live game or a game with no plays
    // is unchanged. Off: the page and the chart's props are byte-for-byte today's.
    'static-wp-line': 'preview',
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
    // G26 (ACC-2026-0358): the Fourth Down Decisions table moves into the Team Stats panel, after the island's last
    // table (Turnovers): in the phone layout's Drives tab right under it, on desktop across the panel's foot
    // (GamePage.astro, DecisionSummary.astro `embedded`). A sibling of the island, never a slot in it, so the island's
    // markup never changes. Its own panel goes; it keeps the #decision-summary-panel anchor (a phone jump to it switches
    // tabs, GamePhoneBlock.astro) and says the rows are the full game (Team Stats has a span picker). Both leagues.
    // Off: the panel as before, byte-for-byte.
    'decision-in-team-stats': 'preview',
    // The football stat surfaces print whole counts grouped by thousands ("4,191", not "4191"): the season and all-time
    // player boards, the player page's season table, Career row and summary, compare, the team page's passing, rushing
    // and receiving tables and leader lines, the pregame Players to Watch card, Season Search and the player chart
    // builder. Rates, percentages and decimals are unchanged. Both leagues. Off: every surface is byte-for-byte today's.
    //
    // ACC-2026-0382 (Jack's feedback, football half; the basketball boards group with fmtInt, #837). One rule:
    // utils/misc.ts groupCount (toLocaleString('en-US')), reached through formatPlayerMetric's and formatPlayerAxis's
    // `group`. The game page's box score and play-by-play are per-game lines and stay as they are.
    'football-count-grouping': 'preview',
    // ACC-2026-0297 (CFBE-9): print and image export on the football leaderboards (team, player, usage), the team pages
    // (season and profile) and the Matchup Builder, both leagues. A print stylesheet (no header, breadcrumbs, footer or
    // controls; tables unclipped with their header repeated; a page break between panels; black on white when the
    // viewer's theme is dark), a Print button, and a Download PNG link under each chart panel that draws the panel's
    // canvases with a title and the page URL (utils/chartExport.ts composeChartPng, the WP chart download's helper).
    // Off: components/PrintExport.astro renders nothing and every surface is byte-for-byte today's.
    'print-export': 'preview',
    // ACC-2026-0141: admin accounts managed in /admin instead of the owner's script (the spec is in the PR that
    // added this flag). Reviewer accounts live in KV (GOP_ADMIN admin:account:<user>,
    // utils/adminAccounts.ts) beside the ADMIN_ACCOUNTS secret, which keeps the owner and always wins on a name.
    // Not 'off': those reviewers can sign in (sign-in can't wait on a preview cookie), a new one must choose a
    // password first (/admin/password), and the owner gets the Accounts tab (with the preview cookie while
    // 'preview'). 'off' is the kill switch: KV accounts are ignored, the tab and its APIs are gone, and sign-in is
    // byte-for-byte today's. scripts/admin-accounts.ps1 keeps working either way (it never touches admin:account:*).
    'admin-accounts': 'preview',
    // CFBE-2 (ACC-2026-0296), Matchup Builder v2, CFB only: a site selector (neutral, at the home team, at the away team),
    // the margin and win probability with home field on a home site, a projected score for each team from the margin
    // plus sdv-py's point total (resources/sdv.ts calculatePredictedTotal, on cfb.ratings' full-season ratings and
    // tempo), expected plays a side, each team's games behind its rating, and a method caption. The ratings are read in the
    // route step (routes/matchup.ts readMatchupRatings); a failed or cut-short read shows "unavailable" and turns the page
    // no-store. Off: the builder renders
    // byte for byte as before (test/matchupBuilderV2.byteIdentity.test.ts), no cfb.ratings read, and a site in the URL
    // changes nothing.
    'cfb-matchup-builder-v2': 'preview',
    // ACC-2026-0301 (TFD-12): a Ratings panel on the CFB season team page (/year/<y>/team/<id>), one row per rating
    // the stack publishes for the team-season, each with its value, rank and a one-line basis (utils/ratingsShelf.ts).
    // Today one row, Net Adj EPA/Play, from the summary row the TeamCard already reads: no request changes. No SRS
    // (no table serves one) and no Elo (the schedule rows' Elo is not the stack's own). Off: the page byte for byte.
    'cfb-ratings-shelf': 'preview',
    // F5 (NM-0065, owner 2026-12-11): one shared processed copy per live game (R2, resources/liveCopy.ts) instead of one
    // per colo's edge cache, and a per-box live cap in the processor (python/app.py live_games_capped: ~25 live football
    // or ~150 other live games on an 8-core box). Infrastructure, not a page: global, never per viewer, so it is 'off' or
    // 'on' and never 'preview'. Off: no R2 read or write, no X-GOP-Live header, today's processor call byte for byte.
    // On since #784 (owner 2026-12-11, NM-0065; R2 rule live-copies-2d clears processed/live/ after 2 days). Roll back: back to 'off' and deploy;
    // the R2 copies under processed/live/ are then never read again. CLAUDE.md "Live shared copy and live cap" has the rest.
    'live-shared-copy': 'on',
};

/** The flags an admin can flip per request -- what the admin tools list. */
export const PREVIEW_FLAG_NAMES = Object.keys(FLAGS).filter((n) => FLAGS[n] === 'preview');

/**
 * The basketball depth layer Plus sells (owner 2026-12-06, Option B; gap G-B on ACC-2026-0181): lineups and on/off, the
 * impact and WAR family, play types and styles, situational splits, shot filters, the league shot map, careers and the
 * college bracketology's tournament odds (owner 2026-12-12: a reader without Plus gets the first rows and the Plus card). The
 * game finder, every league's, is a Plus page of its own ('game-finder', utils/plus.ts isGameFinderPage), not a section.
 * Free keeps scoreboards, game pages, traditional stats, standings, the basic boards and BPM, the one headline impact
 * number (owner 2026-12-07: the player page's and compare's Impact show BPM alone without Plus).
 *
 * While 'gop-plus' is on for the viewer, each of these flags is on only for a Plus viewer (`locals.plus`) or a signed-in
 * admin outside ?admin_view=live (`locals.adminPlus`, hasPlusView), so every
 * section that checks its flag drops out of the free page by itself. The middleware reads a signed-in visitor's
 * entitlement on basketball paths (utils/plus.ts isBasketballPath), the page a Plus viewer gets is no-store, and
 * cacheKey.ts rendersForPlus keeps a Plus viewer off the shared copy; everyone else gets the cached free page.
 * The league shot map, a depth page of its own, the value/POE and lineup leaderboards, the NBA's Season vs Current impact
 * view and the college impact board go to the Plus card instead of a 404 (utils/plus.ts isPlusGatedPage); the pros'
 * impact board shows a viewer without Plus BPM alone (owner 2026-12-11, NM-0374). With 'gop-plus' off, nothing changes.
 */
export const BBALL_PLUS_FLAGS: ReadonlySet<string> = new Set([
    'bball-lineups', 'bball-on-off', 'bball-player-on-off', 'bball-ingame-lineups', 'bball-lineup-shotchart',
    'bball-impact', 'bball-current-impact', 'wnba-current-impact', 'bball-war', 'bball-war-boards', 'bball-epv', 'bball-poe',
    'bball-impact-scatter', 'bball-college-impact-scatter', 'bball-impact-box', 'bball-play-types', 'bball-play-styles', 'bball-situational',
    'wnba-play-styles', 'bball-shot-filters', 'bball-league-shots', 'bball-career', 'bball-bracketology-odds',
]);

/**
 * The basketball market panels Pro sells beside its odds board (owner 2026-12-11 22:00 ET, "Move them to pro odds"): the
 * game page's Lines and markets (BB-G43) and player props (BB-G44). Each is on only for a viewer whose entitlement opens
 * /pro/odds (`locals.pro`, resources/pro.ts proOddsViewer: every Pro tier, never Plus alone) or a signed-in admin (below), so without one the panel and
 * its Data API reads drop out of the page, and our own pregame win probability (BB-G18's card) stays free. Unlike the Plus
 * layer this does not wait on a launch: both flags were preview-only, so no free viewer loses anything, and a preview
 * viewer without Pro gets the page without them too. The middleware reads the entitlement on a basketball game page,
 * a Pro render is no-store, and cacheKey.ts rendersForPro keeps a Pro viewer off the shared copy once either flag is 'on'.
 * A signed-in admin counts as Pro for these two (owner 2026-12-11 23:05 ET), and for nothing else Pro opens: an admin's
 * render is no-store and skips Workers Caching already.
 */
export const BBALL_PRO_FLAGS: ReadonlySet<string> = new Set(['bball-lines', 'bball-props']);
/** The NFL game page's Pro panel (ACC-2026-0367): gated exactly like BBALL_PRO_FLAGS, on an NFL game page. */
export const NFL_PRO_FLAGS: ReadonlySet<string> = new Set(['nfl-props']);

/** Whether a flag's own state (and an admin override) turns it on for this viewer, before any Plus gate. */
export function isFlagLive(
    name: string,
    locals: { preview?: boolean; flagOverrides?: Record<string, boolean> } | undefined,
): boolean {
    // An admin's per-request override wins over both the flag state and the
    // preview cookie; it is only ever populated for an authenticated admin.
    const override = locals?.flagOverrides?.[name];
    if (override !== undefined) return override;
    const state = FLAGS[name] ?? 'off';
    if (state === 'on') return true;
    if (state === 'preview') return locals?.preview === true;
    return false;
}

/**
 * Whether 'gop-plus' has launched for this request: its state is 'on', or an admin's override says so. The basketball
 * depth layer (BBALL_PLUS_FLAGS) turns Plus-only only then; while 'gop-plus' is in preview, a preview viewer keeps
 * today's basketball pages (cacheKey.ts rendersForPlus keys on the same 'on' state).
 */
export function isPlusLaunched(locals: { flagOverrides?: Record<string, boolean> } | undefined): boolean {
    return locals?.flagOverrides?.['gop-plus'] ?? FLAGS['gop-plus'] === 'on';
}

/**
 * Whether a feature renders for this viewer: its flag is live, a Pro-only flag (BBALL_PRO_FLAGS) has a Pro viewer or a
 * signed-in admin, and a Plus-only flag (BBALL_PLUS_FLAGS) has a Plus viewer once Plus launched.
 */
export function isFeatureEnabled(
    name: string,
    locals: { preview?: boolean; flagOverrides?: Record<string, boolean>; plus?: unknown; pro?: unknown; adminAuthed?: boolean; adminPlus?: boolean } | undefined,
): boolean {
    if (!isFlagLive(name, locals)) return false;
    // A signed-in admin counts as Pro for these flags alone (owner 2026-12-11 23:05 ET), so the admin flag toggle shows them;
    // an admin's render is no-store and skips Workers Caching already (middleware.ts withPreviewCacheGuard, cacheKey.ts skipsCache).
    if (BBALL_PRO_FLAGS.has(name) || NFL_PRO_FLAGS.has(name)) return !!locals?.pro || locals?.adminAuthed === true;
    return !BBALL_PLUS_FLAGS.has(name) || !isPlusLaunched(locals) || hasPlusView(locals);
}

/** A Plus viewer, or a signed-in admin outside ?admin_view=live (middleware.ts sets locals.adminPlus). */
export function hasPlusView(locals: { plus?: unknown; adminPlus?: boolean } | undefined): boolean {
    return !!locals?.plus || locals?.adminPlus === true;
}

/**
 * Is the flag public for this request: 'on', or an admin's per-request override. Unlike
 * isFeatureEnabled it is NOT true for a preview-cookie holder, so a 'preview' flag adds nothing to a
 * public-facing surface (the Header's Tools menu) for them. The football Header's league switch asks
 * Astro.locals.preview itself, so a preview viewer sees the preview leagues there (BB-G31).
 */
export function isFeaturePublic(name: string, locals: { flagOverrides?: Record<string, boolean> } | undefined): boolean {
    const override = locals?.flagOverrides?.[name];
    return override !== undefined ? override : FLAGS[name] === 'on';
}
