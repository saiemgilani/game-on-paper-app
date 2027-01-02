import type { FeatureState } from '../types';

export const basketball = {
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
    // "Last seven days" on that hub (ACC-2026-0510; again only where 'bball-hub' is on): the five results that beat the pregame
    // projection by the most (`{league}.schedule` against `rated_priors`, the pregame card's margin) and the five best
    // games by game score (`player_box`). Off: the hub is byte for byte what it was, with none of the three reads.
    'bball-hub-trending': 'preview',
    // BB-G49's dashboards on that hub (again only where 'bball-hub' is on): the season's top 25 by WAR from player_war (the
    // league's stats schema) and "follow a team", a picker whose choice the browser keeps (localStorage, no account, no new
    // route) and whose card is the team's last and next game, record and rank from `{league}.schedule`. Off: no such section,
    // byte for byte, and no player_war or schedule read.
    'bball-hub-dashboards': 'preview',
    // The game excitement index on the basketball game pages (nba/wnba/mbb/wbb, so inside each league's flag): the
    // GEI (sdv-py game_excitement: the processor's, python/nba_game.py, or on a Data API-served final sdv-db's
    // `{lg}.game_excitement` row) on the WP chart's line, as football prints it for a final, with its lead changes and
    // biggest WP swing beside it. ACC-2026-0628: the number is shaded as football's is, against the 1st to 99th percentiles of
    // its own season's games (resources/geiLadder.ts; under 100 games, last season's; its title says which), one more read of
    // that table's index column. Off: the chart island's props are today's, and no game_excitement read. A Data API final
    // without a row it draws from is not held the final's year. On promotion, if the leagues went public before it, purge
    // the basketball pages and cards cached while it was off (purge-game-cache, tags=nba,wnba,mbb,wbb,share-card).
    'bball-gei': 'preview',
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
    // Starred players (ACC-2026-0509) inside each league's flag: a star on every row of /<league>/players and of the
    // leaderboards' player boards whose rows link to a player page, one on the player page, and a "Starred only" filter over
    // the table. The list stays in the browser (localStorage). Off: the pages are today's, byte for byte.
    'bball-starred-players': 'preview',
    // ACC-2026-0360: Season Search for basketball (/nba|wnba|mbb|wbb/search/seasons, inside each league's flag), the
    // football stat-threshold form over the Data API's {lg}.player_season_box_rates (points, rebounds, assists, games,
    // minutes; ESPN's season totals: the pros' regular season, every college game), named one team at a time from
    // player_season_stats (the generic route has no __in). A Plus page once
    // 'gop-plus' is on, as football's. Off: the paths are the site's 404 and nothing is read.
    'bball-season-search': 'preview',
    // ACC-2026-0360 (owner 2026-12-12, NM-0395): career player boards for basketball
    // (/nba|wnba|mbb|wbb/all-time/players/<category>, inside each league's flag), football's all-time boards over the Data
    // API's {lg}.player_career_box: the top 100 careers by points, rebounds, assists, games, minutes, or a per-game or
    // per-36 rate (careers of 500+ minutes), with a Leaderboards entry in the Header. A Plus board once 'gop-plus' is on,
    // teased like football's ('plus-teasers'). The pages and the menu say "Career ... Leaders", never "All-Time": the seasons
    // start in 2001-02 at the earliest (owner 2026-12-21, ACC-2026-0411). Off: the paths are the site's 404, nothing is read
    // and the Header is today's.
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
    // The Daily (ACC-2026-0426): /nba/daily and /wnba/daily and their Header entry, inside each league's flag. The biggest
    // rating moves in the latest update, split into box score and on-court results (the last two dates of
    // `{lg}.current_impact`), then today's games with their market lines. The ratings half also needs 'bball-current-impact'
    // ('wnba-current-impact' for the WNBA) and shows the Plus card without Plus once 'gop-plus' launches; the games half is
    // free. Off: the page is the site's 404 and the Header is today's.
    'bball-daily': 'preview',
    // The daily mini games (ACC-2026-0542): /nba/play and /wnba/play, four games a day a league (mystery player, over or under, fill the
    // grid, perfect five), the same for everyone, dealt from finished seasons' averages (player_stats_base, player_bio). ?date= opens one of
    // the last 30 days. Moves stay in the browser. Free. The Season menu links it. Off: the routes are the site's 404 and the menu has no link.
    'bball-mini-games': 'preview',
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
    // The prediction tracker's log by date (ACC-2026-0460) on /<league>/predictions, inside 'prediction-tracker': each day's
    // record and average miss beside the market line's on the same games: the line saved with the projection before the start,
    // else game_lines. Off: no read and the page is today's, byte for byte.
    'bball-prediction-log': 'preview',
    // The conference board (ACC-2026-0506), /<mbb|wbb>/conferences?season=&conference=, inside each college league's flag: every
    // conference's average, best and worst quarter by adjusted net rating with a dot for each team, and one conference's
    // standings with its conference-only record and margin. From team_strength, the conference reference and the season
    // schedule. The Season menu links it. Off: the route is the site's 404 and the menu has no link.
    'bball-conferences': 'preview',
    // What decides a team's games (ACC-2026-0516) on the team page, inside 'bball-team-season': the five four-factor numbers
    // (its own and its opponents') that differ most between its wins and losses, a target for each and its record by targets
    // met, from game_team_rates. Plus-only once 'gop-plus' launches (BBALL_PLUS_FLAGS): a reader without it gets the Plus card.
    // Off: no read and the page is today's, byte for byte.
    'bball-win-profile': 'preview',
    // Resume (ACC-2026-0507) inside each college league's flag: a section on /<mbb|wbb>/team/[id] with the team's latest team
    // sheet, the bracketology page's columns (Est. NET, RPI, SOS, WAB, record by quadrant), from sdv-db's team_resume. Off: no
    // read and the page is today's, byte for byte.
    'bball-team-resume': 'preview',
    // Possession breakdown (ACC-2026-0505) inside each league's flag: a section on /<league>/team/[id] with offense beside
    // defense in the half court, in transition and on second chances: the share of possessions, points per possession and
    // the league rank, then eFG%, three-point rate, free throw rate and turnovers in each, from sdv-db's situational_team.
    // Off: no read and the page is today's, byte for byte.
    'bball-possession-breakdown': 'preview',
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
    // Where a player's RAPM comes from (ACC-2026-0470) on the NBA and WNBA player pages, wherever 'bball-impact' is on for the
    // viewer: the season rating as a box-score expectation plus what results added (player_impact, with the share of Current impact
    // that is still its starting estimate while that rating shows), then the four factors on each end with their standard errors and
    // the same RAPM split by transition, from player_factor_rapm (the split once the table is rebuilt with it). Off: likewise.
    'bball-impact-factors': 'preview',
    // Roles on the player page (ACC-2026-0502, 0503) inside each league's flag: his play-style archetypes by season with the
    // runner-up, and in the NBA from 2017-18 who he guarded: his matchup possessions by the other player's role, against the 30
    // highest usage rates, and his ten longest matchups (player_play_styles, matchups, player_stats_advanced). The WNBA's needs
    // 'wnba-play-styles' too. The matchups are Plus's once it launches. Off: no read and the page is today's, byte for byte.
    'bball-player-roles': 'preview',
    // Similar players on the NBA and WNBA player pages (ACC-2026-0464): the season's nearest regulars by playing style and by shot
    // locations (player_stats_advanced, player_stats_base, player_shot_zones); ten each, among this season's players or every season's
    // (?pool=all), and within two years of age (?age=2). Without Plus, once it launches: three each, this season. Off: likewise.
    'bball-similar-players': 'preview',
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
    // Salary beside value on that sheet (ACC-2026-0474), inside 'nba-team-cap-sheet': a Worth column after this season's
    // salaries, what each player's wins above replacement (nba_stats.player_war) would cost at the season's league rate
    // (utils/nbaCapValue.ts), with a team total. Seen by whoever sees the sheet, and gone when admin_only_fields holds the
    // salaries or the cap. Off: no read and the sheet is today's, byte for byte.
    'nba-cap-value': 'preview',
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
    // The lineup builder (ACC-2026-0513, 0514), /nba/lineups/build?ids=&team=: up to five players, their daily ratings added up as the
    // five's projected offense, defense and net, a team's best fives around fewer than four, the best fifths for four (by rating or, with
    // 'bball-skills', by one skill), and the five's own season together (current_impact, player_play_styles, lineup_seasons). The ratings are 'bball-current-impact' numbers: once Plus launches a viewer without it
    // gets the Plus card. The Tools menu links it. Off: the route is the site's 404 and the menu has no link.
    'bball-lineup-builder': 'preview',
    // The lineup finder (ACC-2026-0463), /<league>/lineups/find?team=&players=: a team's ratings in every on and off combination of up to
    // five of its players, by opponent third, result, site and last games, and the fives inside one (game_lineups_used,
    // team_strength; the pros' shot_player_games and shot_season_players, college's ncaa_player_box). By period, minutes left,
    // score, garbage time and, for the pros, average opponent shooting, it counts possessions instead (possessions, college's ncaa_possessions).
    // Two NBA or WNBA players also show how each one's shots change with the other on the floor (shot_lineups), and a grid rates every
    // pair of the team's eight most used players. A Plus page like the Lineups tab
    // (BBALL_PLUS_FLAGS): once Plus launches a viewer without it gets the Plus card. The Tools menu links it.
    // Off: the route is the site's 404 and the menu has no link.
    'bball-lineup-finder': 'preview',
    // The player grid (ACC-2026-0463) on the lineup finder (inside 'bball-lineup-finder', so Plus's with it): the team's players as buttons in place of
    // the list. One tap keeps a player on the floor, a second off it, a third lets go, and the group is in the address (?players=&with=).
    // The team page's lineup shot chart ('bball-lineup-shotchart') and the finder link each other with the same group. No read of its own. Off: the list, and no links.
    'bball-lineup-grid': 'preview',
    // Groups of 4, 3 and 2 (ACC-2026-0463). On the lineup finder (inside 'bball-lineup-finder') ?unit= lists the groups inside the open combination's fives,
    // added up on the page under every filter, with no read of its own. On the team page's Lineups tab and the lineups leaderboard it adds the four-man
    // size, offered only for a season whose lineup_seasons has those rows (one more read asks). Off: fives in the finder; 5, 3 and 2 elsewhere.
    'bball-lineup-sizes': 'preview',
    // The player table (ACC-2026-0512), /<nba|wnba>/players/table: up to ten stats the reader picks for one to three seasons, as values,
    // percentiles, z-scores or the change from the season before (ACC-2026-0519), filtered by minutes, team, role, age and height, with a CSV (player_stats_advanced, player_stats_base,
    // player_shot_zones, player_impact, player_play_styles, player_bio; only the tables the picks need). A Plus page
    // (BBALL_PLUS_FLAGS): once Plus launches a viewer without it gets the Plus card. The Tools menu links it. Off: the site's 404.
    'bball-player-table': 'preview',
    // Teams Tonight (ACC-2026-0515), /nba/teams/tonight: every NBA team's rating with the players ESPN's injury list has as Out taken
    // out, beside its rating with everyone, and the absences that cost the most (current_impact, player_stats_advanced,
    // espn_injuries, player_crosswalk). The ratings are 'bball-current-impact' numbers: once Plus launches a viewer without it gets
    // the Plus card. The Season menu links it. Off: the route is the site's 404 and the menu has no link.
    'bball-team-tonight': 'preview',
    // Ratings by date (ACC-2026-0426), /<nba|wnba>/players/ratings?season=&date=: every player's daily rating as it stood on a past rating date,
    // ranked among those with enough possessions by then, beside where the player is now (current_impact, player_impact). The ratings follow
    // 'bball-current-impact' / 'wnba-current-impact': once Plus launches a viewer without it gets the Plus card. The Leaderboards menu links
    // it. Off: the route is the site's 404 and the menu has no link.
    'bball-past-ratings': 'preview',
    // The trade builder (ACC-2026-0426), /nba/teams/trade?team=&with=&send=&get=: players moved between two NBA teams, and each team's rating
    // and 82-game win pace before and after (current_impact, player_stats_advanced; a point's worth in wins is static/team-wins-model.json).
    // The ratings are 'bball-current-impact' numbers: once Plus launches a viewer without it gets the Plus card. The Tools menu links it.
    // Off: the route is the site's 404 and the menu has no link.
    'bball-trade-builder': 'preview',
    // Projected box scores (ACC-2026-0426), /nba/projections: each NBA player's chance of playing, minutes and stats in the next game,
    // kept as they were before tip-off, with how far the season's have been off (projected_box, projected_box_grades). A Plus page
    // (BBALL_PLUS_FLAGS): once Plus launches a viewer without it gets the Plus card. The Season menu links it. Off: the site's 404.
    'bball-projected-box': 'preview',
    // Save image (ACC-2026-0517): a button on the breadcrumb's line of the basketball pages (layouts/GenericPage.astro; on the game pages
    // 'print-export' has the canvas charts, this the rest) that saves a table or drawn chart as a PNG with the page's title, address and day (utils/saveImage.ts). Client-side
    // only: no read, nothing sent, no library. Tables stop at 50 rows and say so; team logos are left out. Off: not a byte.
    'bball-save-image': 'preview',
    // The projection of any two teams at either home or a neutral site (ACC-2026-0504) on the team compare page (inside
    // 'bball-team-compare'), when it holds exactly two: the pregame card's arithmetic over each team's newest `rated_priors`
    // rows, with the ratings and home court shown as steps. Off: no read and the page is byte for byte what it was.
    'bball-matchup-projection': 'preview',
    // The career chart (ACC-2026-0518) under the player comparison (inside 'bball-compare'): one stat (?career=) over every season of the
    // compared players, by season, age or year in the league (?by=), drawn on the server with its numbers in a table
    // (player_stats_advanced and the stat's own table, by player; college's player_season_box_rates, player_value and
    // shot_season_players). The pros also line up by career game or by date: a rolling average of player_game_logs, or Current impact
    // (current_impact), over the games each one missed (team_game_logs, the WNBA's shot_quality_game), and ?near= lists the careers closest
    // to one player's, by BPM and minutes (player_impact, player_stats_advanced). Plus-only once
    // 'gop-plus' launches (BBALL_PLUS_FLAGS): a reader without it gets the Plus card. Off: no read and the page is byte for byte what it was.
    'bball-career-chart': 'preview',
    // Career arcs (ACC-2026-0471), the NBA, inside 'bball-career-chart' (so Plus's with it): lined up by age, a rating's chart also shows the middle half
    // of the league at each age, its median, and how many of a player's seasons beat it (static/nba-age-norms.json, no read; an age with too few
    // seasons shows nothing). The player page's Career section links it. Off: the page is byte for byte what it was.
    'bball-career-arcs': 'preview',
    // Season outlook (ACC-2026-0529) on the team page: the season's daily simulations as lines, the projected wins (the pros' with their middle 80%)
    // and the odds (`season_sims`), and for the pros the latest day's chance of every win total and finishing place. College's odds need 'bball-bracketology-odds', as on the bracketology page. Off: no read.
    'bball-odds-history': 'preview',
    // Method pages (ACC-2026-0468), /<league>/methods: what each rating measures, how it is made, how it tested, where it fails, and the dated
    // changes to published numbers (utils/methods.ts, no read). The Impact panel, Teams Tonight and the lineup builder link it.
    // Off: the site's 404 and no link.
    'bball-methods': 'preview',
    // Lineup bubbles (ACC-2026-0520) above the team page's Lineups table (inside 'bball-lineups', so Plus's with it): the table's units by
    // possessions and net rating, minutes as the size, one player's picked out (?lplayer=). No read of its own. Off: not a byte.
    'bball-lineup-bubbles': 'preview',
    // Any stat on either axis of the lineup bubbles (ACC-2026-0520), inside 'bball-lineup-bubbles': ?x= and ?y= over the Lineups table's columns, and
    // the league's units of that size behind the team's, in grey (one more `lineup_seasons` read, shared by all its teams). Off: possessions against net rating, no read.
    'bball-lineup-axes': 'preview',
    // Among the league leaders (ACC-2026-0530) on the NBA and WNBA player page: every season's place in the top 20 (WNBA 10) of a counting stat, from
    // the ranks in the league's season totals (player_stats_base). Off: no read and not a byte.
    'bball-player-ranks': 'preview',
    // The same for college (ACC-2026-0530): every season's place in the top 50 of Division I and the top 5 of the conference in a counting stat, from
    // player_season_total_ranks. Off: no read and not a byte.
    'bball-college-ranks': 'preview',
    // Roster moves (ACC-2026-0525) on a college team's page: who is back, came in from which college, is new, and left since last season, with each
    // player's averages in both seasons (roster_moves). Off: no read and not a byte.
    'bball-roster-moves': 'preview',
    // Most needed players (ACC-2026-0724) on a men's college team's page: how many points a game, and how many places, the team is worse
    // without each, from a saved copy (static/mbb-most-needed.json) and the season's team ratings. Tested on missed games before it was built.
    // Off: no read and not a byte.
    'bball-most-needed': 'preview',
    // A men's college team's record and margins as if every game were on a neutral court (ACC-2026-0724), inside 'bball-team-season': the home
    // edge, by crowd, comes out of each margin (utils/neutralCourt.ts). On, the schedule reads add `attendance`. Off: today's reads and not a byte.
    'bball-neutral-results': 'preview',
    // The sum of a five's daily ratings beside its own net (ACC-2026-0462), a Players column on the NBA and WNBA lineup finder's fives, the team
    // page's Lineups table (fives per 100 possessions) and the league's Lineups board, the WNBA's at 85% (utils/lineupSum.ts): `current_impact` on its latest day, zero at the league average. The ratings are
    // 'bball-current-impact' ('wnba-current-impact') numbers, so a viewer that flag is locked for gets no column. Off: no read and not a byte.
    'bball-lineup-sum': 'preview',
    // Team history (ACC-2026-0528), /<league>/teams/history?team=: up to three of a team's season numbers over every season we have, a chart
    // each, as values or ranks (team_season_rates split `all`, team_strength). The team page links it. Off: the site's 404 and no link.
    'bball-team-history': 'preview',
    // Best and worst games (ACC-2026-0539), /<league>/teams/range: every team's worst, typical and best game of a season by margin, points
    // scored or points allowed, with or without its one best and one worst (the season's schedule). The team page links it. Off: the site's 404
    // and no link.
    'bball-team-range': 'preview',
    // Preseason outlook (ACC-2026-0316), /<mbb|wbb>/teams/preseason: every team before its season, a rating with its likely range, a projected
    // record, the share of minutes back and the top player kept, added and lost (preseason_outlook), and where it stands now (team_strength).
    // The team page links it. Off: the site's 404 and no link.
    'bball-preseason': 'preview',
    // Records against the spread (ACC-2026-0523), /<league>/teams/betting: every team against the closing spread, in all, as favorite, underdog,
    // at home and away, and its games over the total (schedule, game_lines). A team with few priced games is listed below the ranked ones. The team page
    // links it. Off: the site's 404 and no link.
    'bball-betting-record': 'preview',
    // Coaching staffs (ACC-2026-0540), /{nba,wnba}/coaches/staff: every team's head coach and assistants by season, and ?coach= one coach's jobs
    // over the years (`coaches`, the leagues' own staff lists). The team page links it. Off: the site's 404 and no link.
    'bball-coach-staff': 'preview',
    // Who plays when (ACC-2026-0521), /<league>/teams/rotation?team=: for each minute of the game, the share of a player's games spent on the
    // floor then, over a season or the last 5, 10 or 20 games (game_stints), who plays each position's minutes (an estimate from listed position, height and assists), and ?player= one player's shifts, a row a game. The team page links it. Off: the site's 404 and no link.
    'bball-rotation-minutes': 'preview',
    // The season wall (ACC-2026-0715), /<league>/teams/wall?team=: every game of a team's season as a row and every minute as a cell, colored by how far
    // ahead or behind the team was (sdv-db game_margins; until it is loaded, one saved season of each pro league), with an average row; without ?team=,
    // every NBA or WNBA team's season, small. The team page and the menu link it. Off: the site's 404 and no link.
    'bball-season-wall': 'preview',
    // A group over the wall (ACC-2026-0716), ?players=&with= on a team's season wall: when up to five chosen players were on (or off) the floor, with the
    // group's minutes, plus/minus and share of the time ahead. Plus. Off: the wall alone.
    'bball-wall-group': 'preview',
    // Who sets up whom, /<league>/teams/networks?team=&season=&games=: a team's assists by passer and scorer as a grid of squares and a table, and
    // its blocks by blocker and shooter, both ways, counted from ESPN's play-by-play (pbp, by the team's games in schedule). The team page
    // links it. Off: the route is the site's 404 and the team page has no link.
    'bball-networks': 'preview',
    // League minutes, /nba/players/minutes?team=&sort=: every NBA player's projected minutes and chance of playing in the next game, beside the season
    // average (projected_box, the rows behind 'bball-projected-box'). A Plus page (BBALL_PLUS_FLAGS): once Plus launches a viewer
    // without it gets the Plus card. The Season menu links it. Off: the site's 404 and no link.
    'bball-league-minutes': 'preview',
    // Without garbage time, /<league>/teams/garbage-time?season=&sort=: every team's ratings, shooting and turnovers with garbage time left out, and
    // how far that moves its net rating. On the team page, ?garbage=out does the same to On/Off and to the five-man lineups
    // (situational_team, situational_player, situational_lineup). Plus's (BBALL_PLUS_FLAGS), like the sections it changes.
    // Off: the site's 404, and the team page reads nothing and is byte for byte what it was.
    'bball-garbage-free': 'preview',
    // Skill scores (ACC-2026-0511, badges 0533, team grades 0535), /nba/players/skills: ten skills a player from the tracking and hustle tables, small
    // samples pulled toward average (utils/skills.ts), as percentiles, badges and team ranks. A Leaderboards menu entry for the NBA. Off: the site's 404
    // and no entry.
    'bball-skills': 'preview',
    // Skills and impact (ACC-2026-0532), a view of the skills page (inside 'bball-skills' and 'bball-impact'): what each regular's ten skills have usually
    // been worth in RAPM, beside the season's own (player_impact). RAPM is Plus's once Plus launches: a viewer without it gets the card and no read.
    // Off: no tab, no read.
    'bball-skill-impact': 'preview',
    // All meetings of two teams (ACC-2026-0524) on the team compare page (inside 'bball-team-compare'), when it holds exactly two: the
    // record, home and away splits, streak, biggest win and every game since 2001-02 (the league's `schedule`). Off: no read.
    'bball-series-history': 'preview',
    // BB-G59: /<league>/series (a season's playoff series by round) and /<league>/series/<id> (one series: the game strip
    // with the series score after each game, both teams' totals, each player's per-game line and his shift from the regular
    // season), NBA and WNBA, read from sdv-db's playoff_series_games / _teams / _players (sdv-py BB-D43). Off: both routes
    // are the site's 404. MBB / WBB: /<league>/tournaments (a season's tournaments, each with its teams' runs) and
    // /<league>/tournaments/<run_id> (one team's run in the NCAA tournament, a conference tournament, the NIT ...), from
    // tournament_run_games / _teams / _players.
    'bball-series': 'preview',
    // Early-season tournaments (ACC-2026-0526) inside each college league's flag: /<mbb|wbb>/tournaments/early lists a season's
    // events with their fields and winners, and /tournaments/early/<season>-<event> shows one event's brackets by round, each game
    // against its projection, and the standings. From the schedule's notes, rated_priors and team_strength. The Tournaments page
    // links it ('bball-series'). Off: both routes are the site's 404 and that page has no link.
    'bball-early-events': 'preview',
    // Blended player rating (ACC-2026-0497), /<mbb|wbb>/players/rating: one rating a player from the box score, last season's rating and
    // on-court results, with its offense and defense, from a saved copy (static/<league>-blended-rating.json) and not a table. The
    // leaderboards' board list links it. Off: both routes are the site's 404 and the list has no entry.
    'bball-blended-rating': 'preview',
    // NCAA tournament history (ACC-2026-0536) inside each college league's flag: /<mbb|wbb>/tournaments/ncaa, one season's bracket with
    // every seed and score (men from 1985, women from 1982) and each season's title game, from ncaa_tournament_games. The Tournaments
    // page links it ('bball-series'). Off: the route is the site's 404 and that page has no link.
    'bball-ncaa-history': 'preview',
    // Bracket simulator (ACC-2026-0527), inside 'bball-bracketology': /<mbb|wbb>/bracketology/pick, the projected field to fill in or
    // simulate, with each game's margin and chance from the rated_priors ratings; the picks live in the link. The bracketology page
    // links it. Off: both routes are the site's 404 and that page has no link.
    'bball-bracket-picker': 'preview',
    // Playoff scorers (ACC-2026-0475): /nba/series/scorers, one postseason's scorers (2002 on) with points and true shooting against
    // what each opponent allowed, and ?view=windows, the same over three postseasons with percentiles since 2002, a Plus page once Plus
    // launches (utils/plus.ts). From playoff_series_players and team_season_rates. The playoff series page links it ('bball-series').
    // Off: the route is the site's 404 and that page has no link.
    'bball-playoff-scorers': 'preview',
    // Draft page (ACC-2026-0465) inside each college league's flag: /<mbb|wbb>/draft, a draft class (NBA 2006 on, WNBA 2018 on) with
    // each pick's last college season; ?view=board, the reader's own order of a past class or of the next one, kept in their browser;
    // and ?view=seasons, each pick's college seasons, a Plus page once Plus launches (utils/plus.ts). From nba / wnba draft and
    // mbb / wbb player_value. The college players page links it. Off: both routes are the site's 404 and that page has no link.
    'bball-draft-board': 'preview',
    // BB-G58: four-factor point accounting, inside 'bball-team-season' (the season block's factor-points table) and
    // 'bball-lineups' (a Four-factor points basis): the net rating per 100 split into eFG, turnover, rebounding and
    // free-throw points against the league average, for offense and defense, read from sdv-db's team_season_rates and
    // lineup_seasons (sdv-py BB-D42; the parts add up to the net rating). Off: the block and tab are unchanged.
    'bball-factor-points': 'preview',
    // BB-G61: a Depth ladder section on /<league>/team/[id]: the team's players on the producer's WAR tiers (sdv-db's
    // roster_tiers: Star, Starter, Rotation, Bench, Fringe by WAR percentile among the players over a possession floor, a traded
    // player on each of his teams; sdv-py BB-G61; college ?tiers=d1|conference) beside the league's
    // median players per team in each tier (roster_tier_shape). No tier, no rung; a season with no ladder yet has no section.
    // The pros' pages; a college page also needs 'bball-depth-ladder-college', next. Off: no read, no section.
    'bball-depth-ladder': 'preview',
    // The same ladder on /mbb and /wbb /team/[id], inside 'bball-depth-ladder' (owner 2026-12-05, "NBA only for now"): the current
    // season's roster_tiers leave most of Division I without one. Promote it once they cover every team. Off: no read, no section.
    'bball-depth-ladder-college': 'preview',
    // B1.3 (ACC-2026-0331): a Schedule effect section on /mbb and /wbb /team/[id], the football team page's panel for college
    // basketball: how much of the season's Adj. EM is the team's own margin, its opponents and home court, with every game's
    // line (and how much it moved the rating) in an expandable table. Read from sdv-db's team_adjustment_ledger, the producer's
    // per-game split (sdv-py mbb_adjustment_ledger / wbb_adjustment_ledger); until that table is served there is no section.
    // Off: no read, no section.
    'bball-schedule-effect': 'preview',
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
    // Live college lineups (ACC-2026-0293), on a live men's or women's college game's page: who is on the floor now with each player's stint
    // and margin (in the Latest strip, so it needs 'bball-latest-strip'), and the shift chart so far, both worked out from the substitutions in
    // ESPN's play-by-play. A finished game's chart is 'bball-shift-chart'. Off: the page is today's, byte for byte.
    'bball-live-lineups': 'preview',
    // BB-G41's Latest strip on /<league>/game/[id] for a live game only (in progress, halftime, end of a period): the
    // last five plays newest first with their WP change, beside a half court drawing the last few located shots with
    // the older ones faded. No read: it is the page's own plays, and while live a script refetches the page every 30 s to
    // swap the strip in, stopping at the final. Off, or a final: the game page is today's, byte for byte.
    'bball-latest-strip': 'preview',
    // ACC-2026-0495: "Match my broadcast" in that strip's panel (so it needs 'bball-latest-strip'): the page runs 15 to 120
    // seconds behind, so it doesn't give away a play the reader's TV hasn't shown. The choice stays in the browser. Each
    // refetched strip waits that long, and a page opened during the game, or up to 5 hours after tip-off, is covered that
    // long with the score out of the tab's title (basketball/broadcastDelay.ts). Off: the game page is today's, byte for byte.
    'bball-broadcast-delay': 'preview',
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
    // BB-D24), then the ten biggest plays (epv_plays). All four leagues (BB-G46 added the WNBA and college). Off: no read and the game page is today's, byte for byte.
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
    // The team page's lineup shot chart (BB-G52) on /<league>/team/[id], inside each league's flag: the team's offense or
    // defense season shots with up to five of its players on or off the floor, by square or zone against the league (sdv-db's
    // shot_lineups, filtered in the route), after the Lineups and On/Off sections. Off: no read and the team page is today's,
    // byte for byte.
    'bball-lineup-shotchart': 'preview',
    // ACC-2026-0531: one set of shot chart controls on /<league>/players/[id], /<league>/team/[id] and its lineup shot chart:
    // the view (squares, hexes, zones, density, makes and misses), the bin size, the league or the full season to compare
    // with, the opponent's published rank (team_strength) and garbage time (the producer's is_garbage_time on the pros'
    // possessions; college's shots have no clock, so no menu there), kept in the URL (`?shot_view=` and the rest). A game's
    // shot filters ('bball-shot-filters') gain the density and zone views and the garbage-time menu. The small squares are
    // set against the league's own 2.5 ft squares (shot_league_context's `square` rows). Off: no read, the shot
    // reads are today's and so is every page, byte for byte.
    'bball-shot-views': 'preview',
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
    // view adds player_impact's RAPM, SPM and BPM families (O- and D-RAPM, never the offset o_adj_rapm / d_adj_rapm) to the shooting
    // axes and opens on O-RAPM against D-RAPM with the median crosshair; `?view=teams` plots team_strength's ratings
    // and four factors. A season with nothing on the impact axes yet (no rows, or nobody at the possessions bar early in the
    // season) opens on the shooting axes with a note saying which (routes/basketball/scatter.ts ImpactUnrated). Off: no read
    // and the scatter page is today's, byte for byte. College has its own flag, next.
    'bball-impact-scatter': 'preview',
    // BB-G10's views on /mbb/scatter and /wbb/scatter (ACC-2026-0366), inside each league's flag: the player view adds
    // ncaa_rapm's league-wide O-, D- and net RAPM (joined to the page's ESPN ids through ncaa_player_crosswalk, season by
    // season) to the shooting axes and opens on O-RAPM against D-RAPM; `?view=teams` plots team_strength's ratings and four
    // factors. Both keep the conference filter. College has no SPM or BPM, so its impact axes are RAPM's three; a season with none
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
    // The basketball leagues' copies of the pages the site shares (/nba/glossary, /wnba/about, /mbb/pricing,
    // /wbb/data-sources, /nba/changelog; utils/sitePages.ts, pages/[league]/): the Header, Footer and Plus links keep a
    // basketball reader under their league's header, as the NFL's copies do. Off: the copies are the site's 404 and the
    // links go to the college pages, as before (ACC-2026-0390).
    'bball-site-pages': 'preview',
    // The basketball leaderboards' metric help: a "?" beside each column the glossary defines, opening the entry in a
    // popover on tap, as the football boards' 'metric-help' does (utils/metricHelp.ts BASKETBALL_METRIC_GLOSSARY_TERMS,
    // components/routes/BasketballLeaderboardsRoute.astro). Off: the boards are unchanged.
    'bball-metric-help': 'preview',
    // The basketball leaderboards' spread chart: one dot for every row on the column the board is sorted by, above the
    // table, closed on phones until it is opened (components/leaderboards/SpreadStrip.astro, utils/spreadStrip.ts;
    // ACC-2026-0499). Off: the boards are unchanged.
    'bball-spread-chart': 'preview',
    // The basketball player pages' report card: a letter grade for each skill the page already ranks the player on (finishing,
    // shooting, play types, impact), read from the panels under it (components/nba/PlayerReportCard.astro,
    // utils/reportCard.ts; ACC-2026-0501). Off: the page is unchanged.
    'bball-report-card': 'preview',
    // Timeout habits (ACC-2026-0538), /nba/teams/timeouts: how many timeouts each team, or each coach, uses, how early the first one comes, how
    // often a run against the team gets one, and how many are left late. Habits, never ranked. The rows ship with the site
    // (static/nba-timeout-habits-*.json). Off: the site's 404 and no menu entry.
    'bball-timeout-habits': 'preview',
    // Player ranks (ACC-2026-0227), /<league>/players/ranks: a season's players with their rank in every box-score number, per game, per 36 minutes
    // and shooting, among those with enough minutes (player_season_ranks). Off: the site's 404, no menu entry and no link on the players page.
    'bball-player-rank-table': 'preview',
    // The player box by part of the game (ACC-2026-0227), on a finished game's page: a select shows one period, or the game without garbage time
    // (game_player_box_splits). Off: no read and the page is today's, byte for byte.
    'bball-box-splits': 'preview',
    // The player box for the minutes the reader picks (ACC-2026-0227), a panel on an NBA or WNBA final's page, counted from the plays and the shift
    // chart's stints: it needs 'bball-shift-chart' on, and draws nothing when the count is far from the official box. Off: the page is today's.
    'bball-minutes-box': 'preview',
    // Pick a stretch of a final on its lead chart (ACC-2026-0717): the score, player lines, shots and lineups of those minutes alone, in the minutes
    // box's panel. It needs 'bball-minutes-box'; the whole game equals the box score or nothing is drawn. Off: the panel is the minutes box's.
    'bball-game-stretch': 'preview',
    // Best stretches (ACC-2026-0471), /nba/players/stretches: each player's best run of two to five straight seasons by regularized plus-minus,
    // with its error, for all seasons or one decade. The rows ship with the site (static/nba-best-stretches.json). Off: the 404 and no menu entry.
    'bball-best-stretches': 'preview',
    // Multi-year impact, /nba/players/multi-year: each player's regularized plus-minus over the last three or five seasons at once, over all since
    // 1996-97, or with older possessions fading, and its error. The rows ship with the site (static/nba-multi-year.json). A Plus page
    // (BBALL_PLUS_FLAGS): once Plus launches a viewer without it gets the Plus card. Off: the site's 404 and no menu entry.
    'bball-multi-year-impact': 'preview',
    // College programs in the NBA (ACC-2026-0465), /mbb/pros: how many NBA players each school has sent since the 2003 draft, and what they did
    // there. The rows ship with the site (static/mbb-college-pros.json). Off: the site's 404 and no link on the players page.
    'bball-college-pros': 'preview',
    // Shot defense (ACC-2026-0257), /nba/players/shot-defense: what shooters made with each player as the closest defender, against what they usually
    // make, a season at a time. The rows ship with the site (static/nba-shot-defense.json). Off: the site's 404 and no menu entry.
    'bball-shot-defense': 'preview',
    // ACC-2026-0458: a finished basketball game (two days old or more) opens from one stored copy, as finished football games
    // do, instead of from seven Data API tables or ESPN and the processor; the page draws the same game either way. A page
    // that had to do the reads stores what it read, after it has answered (resources/basketballPack.ts). Off: every render
    // reads as before, and nothing is stored but what the bulk builder is told to build.
    'bball-packs': 'preview',
} as const satisfies Record<string, FeatureState>;
