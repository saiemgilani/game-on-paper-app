/** The season range as plain constants: no runtime imports, so the proxy can use it without the data layer. */

import type { LeaderBars } from "./data/leaders";

/**
 * First season the site lists: 1997-98. Every shots file from 1998 has the columns, dtypes and legacy
 * frame the site reads, and its attempts equal the published FGA for every shooter. 1996-97 (1997)
 * is left out: whole games have no shot locations (shots parked at the hoop), some shots have no team
 * (team_id 0), shot_distance disagrees with x/y for 10% of shots, and the three-point line was 22 ft
 * all round, which court.ts does not draw. 1998-2010 park most layups, dunks and tips at the hoop
 * centre (0, 0); the README lists that caveat. Measured 2026-10-01.
 */
export const FIRST_SEASON = 1998;

/** `nba_stats_shots` holds shots_1997..shots_2027 (2026-27: shots, season players, league context and player games, checked 2026-11-03). Bump when a season lands. */
export const FIRST_DATA_SEASON = 1997;
export const LAST_KNOWN_SEASON = 2027;

/** A season a URL may name: listed now, or the next one once it is published. */
export function isAddressableSeason(year: number): boolean {
  return Number.isInteger(year) && year >= FIRST_SEASON && year <= LAST_KNOWN_SEASON + 1;
}

/** 2012-13 is the Nets' first Brooklyn season; through 2011-12 they are New Jersey (NJN in the release). */
export const FIRST_BROOKLYN_SEASON = 2013;

/** The Nets' tricode in a season, as the release files spell it. */
export function netsTricode(season: number): "BKN" | "NJN" {
  return season < FIRST_BROOKLYN_SEASON ? "NJN" : "BKN";
}

/** The WNBA's first season (1997) and the last one the shots and schedule releases hold (checked 2026-10-12). Bump when a season lands. */
export const WNBA_FIRST_SEASON = 1997;
export const WNBA_LAST_KNOWN_SEASON = 2026;

/**
 * WNBA regular-season games per team: [first season, games], ascending. Measured 2026-10-12 as the distinct regular-season
 * (102…) game ids per team in wehoop-wnba-stats-data's shots and player game logs, 1997-2026 (every team the same count).
 */
const WNBA_SEASON_GAMES: readonly (readonly [number, number])[] = [
  [1997, 28], [1998, 30], [1999, 32], [2003, 34], [2020, 22], [2021, 32], [2022, 36], [2023, 40], [2025, 44],
];
/** A season's length; a season after the table takes the latest length until the table is bumped with LAST_KNOWN_SEASON. */
export function wnbaSeasonGames(season: number): number {
  return [...WNBA_SEASON_GAMES].reverse().find(([from]) => season >= from)?.[1] ?? WNBA_SEASON_GAMES[0][1];
}

/**
 * D31: the rolling leaders' per-game bars, the NBA's 5 FGA / 3 3PA scaled by WNBA ÷ NBA team FGA per game that season.
 * Measured 2026-10-12 on the regular-season shots (wehoop-wnba-stats-data, hoopR-nba-stats-data; Task 5 Step 0): the ratio
 * is 0.707-0.827 in every season 1997-2026 (2026: 68.63 / 89.09), so the rounded bars are 4 and 2 in every one.
 */
export function wnbaLeaderBars(_season: number): LeaderBars {
  return { fga: 4, fg3a: 2 }; // ponytail: one value for every measured season; a season that rounds differently gets a table
}

/** ESPN's men's college scoreboard has finals from 2002-11-14 (season 2003). The last season listed: 2026-27 since BB-D29, once its stats.ncaa.org shots landed (2026-11-12: shot_coverage 2027 attributed_share 0.975, meets_floor). */
export const MBB_FIRST_SEASON = 2003;
export const MBB_LAST_KNOWN_SEASON = 2027;
/**
 * Median completed regular-season games (ESPN season_type 2, conference tournaments included) of a D-I team, [first season,
 * games] ascending. Measured 2026-12-15 over hoopR-mbb-data schedules 2003-2026 (test/fixtures/mbb/season_games.json); teams
 * vary about +-2 around it. The scale of plan #6's season-total thresholds (rankMins).
 */
const MBB_SEASON_GAMES: readonly (readonly [number, number])[] = [
  [2003, 29], [2007, 31], [2008, 30], [2009, 31], [2012, 32], [2020, 31], [2021, 24], [2022, 32], [2025, 33], [2026, 32],
];
/**
 * Owner ruling D31: the rolling leaders' per-game bars, the NBA's 5 FGA / 3 3PA scaled by league-average team FGA per game over
 * the NBA's in the same season (test/fixtures/mbb/leader_bars.json, Task 1 Step 1b): 0.649-0.661 in every season 2019-2026,
 * so 3 / 2 throughout, and for any season outside 2019-2026 too.
 */
export function mbbLeaderBars(_season: number): LeaderBars {
  return { fga: 3, fg3a: 2 }; // ponytail: one value for every measured season, as wnbaLeaderBars; a season that rounds differently gets a table
}
export function mbbSeasonGames(season: number): number {
  return [...MBB_SEASON_GAMES].reverse().find(([from]) => season >= from)?.[1] ?? MBB_SEASON_GAMES[0][1];
}
/**
 * Owner ruling D44 (R6): the scale of the college rank / scatter thresholds is the season's games in scope, regular season AND
 * postseason (the college dashboards include the postseason, D23): the median D-I team's completed season_type 2 or 3 games,
 * measured over hoopR-mbb-data schedules 2003-2026 (test/fixtures/mbb/games_in_scope.json, Task 1 Step 1; re-measured 2026-12-15).
 * [first season, games] ascending; a season past the table takes the latest. Plan #9 makes rankMins read it through BASKETBALL.mbb.gamesInScope.
 */
const MBB_GAMES_IN_SCOPE: readonly (readonly [number, number])[] = [
  [2003, 29], [2006, 30], [2007, 31], [2009, 32], [2018, 33], [2020, 31], [2021, 24], [2022, 32], [2023, 33],
];
export function mbbGamesInScope(season: number): number {
  return [...MBB_GAMES_IN_SCOPE].reverse().find(([from]) => season >= from)?.[1] ?? MBB_GAMES_IN_SCOPE[0][1];
}

/** ESPN's women's college scoreboard has finals from 2002-11-10 (season 2003). The last season listed: 2026-27 since BB-D29, once its stats.ncaa.org shots landed (2026-11-12: shot_coverage 2027 attributed_share 0.976, meets_floor). */
export const WBB_FIRST_SEASON = 2003;
export const WBB_LAST_KNOWN_SEASON = 2027;
/**
 * Median completed regular-season games (ESPN season_type 2, conference tournaments included) of a D-I women's team, [first
 * season, games] ascending. Measured 2026-10-19 over wehoop-wbb-data schedules 2003-2026 (test/fixtures/wbb/season_games.json);
 * teams vary about +-2 around it. The scale of plan #6's season-total thresholds (rankMins).
 */
const WBB_SEASON_GAMES: readonly (readonly [number, number])[] = [
  [2003, 28], [2004, 29], [2007, 30], [2013, 31], [2015, 30], [2016, 31], [2020, 30], [2021, 22], [2022, 30], [2023, 31], [2025, 30], [2026, 31],
];
/**
 * Owner ruling D31: the rolling leaders' per-game bars, the NBA's 5 FGA / 3 3PA scaled by WBB over NBA league-average team FGA
 * per game in the same season (test/fixtures/wbb/leader_bars.json, Task 1 Step 1b): 0.656-0.671 in every season 2019-2026, so
 * 3 / 2 throughout, and for any season outside 2019-2026 too.
 */
export function wbbLeaderBars(_season: number): LeaderBars {
  return { fga: 3, fg3a: 2 }; // ponytail: one value for every measured season, as mbbLeaderBars; a season that rounds differently gets a table
}
export function wbbSeasonGames(season: number): number {
  return [...WBB_SEASON_GAMES].reverse().find(([from]) => season >= from)?.[1] ?? WBB_SEASON_GAMES[0][1];
}
/**
 * Owner ruling D44 (R6): the college thresholds' scale, regular season AND postseason (the college dashboards include the
 * postseason, D23): the median D-I team's completed season_type 2 or 3 games, measured 2026-10-19 over wehoop-wbb-data schedules
 * (test/fixtures/wbb/games_in_scope.json). [first season, games] ascending; a season past the table takes the latest.
 */
const WBB_GAMES_IN_SCOPE: readonly (readonly [number, number])[] = [
  [2003, 29], [2007, 30], [2008, 31], [2020, 30], [2021, 23], [2022, 30], [2023, 31], [2024, 32], [2025, 30], [2026, 32],
];
export function wbbGamesInScope(season: number): number {
  return [...WBB_GAMES_IN_SCOPE].reverse().find(([from]) => season >= from)?.[1] ?? WBB_GAMES_IN_SCOPE[0][1];
}
