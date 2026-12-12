/**
 * The basketball all-time player boards (ACC-2026-0360, behind 'bball-all-time'): football's all-time boards
 * (routes/allTime.ts) over the Data API's `{lg}.player_career_box` (sdv-db #404: one row per ESPN athlete, the
 * player's season box totals summed over every season the season table holds, and six career rates). Kept free of the Data API
 * client so the middleware can import the path gate.
 *
 * As in Season Search, the category whitelist is all that stands between the URL and the API's `order=`: a path
 * naming any other column is the site's 404.
 */
import type { BasketballLeague } from './league';

export const BBALL_ALL_TIME_FLAG = 'bball-all-time';

/** The rates sdv-db leaves null under this many career minutes (sdv-db CAREER_MIN_MINUTES). */
export const BBALL_CAREER_MIN_MINUTES = 500;

/** The rows a board shows: the top 100, as football's. */
export const BBALL_ALL_TIME_LIMIT = 100;

/** Which three stat columns a board shows beside games and minutes: the totals, per game or per 36 minutes. */
export type BballAllTimeGroup = 'totals' | 'per_game' | 'per36';

export interface BballAllTimeCategory {
    /** the board's name in its title, select and copy */
    title: string
    group: BballAllTimeGroup
}

/** Every board, in the select's order; the key is the `player_career_box` column it sorts by (all indexed, sdv-db indexes.py). */
export const BBALL_ALL_TIME_CATEGORIES: Record<string, BballAllTimeCategory> = {
    pts: { title: 'Points', group: 'totals' },
    reb: { title: 'Rebounds', group: 'totals' },
    ast: { title: 'Assists', group: 'totals' },
    games: { title: 'Games', group: 'totals' },
    minutes: { title: 'Minutes', group: 'totals' },
    pts_pg: { title: 'Points per Game', group: 'per_game' },
    reb_pg: { title: 'Rebounds per Game', group: 'per_game' },
    ast_pg: { title: 'Assists per Game', group: 'per_game' },
    pts_per36: { title: 'Points per 36 Minutes', group: 'per36' },
    reb_per36: { title: 'Rebounds per 36 Minutes', group: 'per36' },
    ast_per36: { title: 'Assists per 36 Minutes', group: 'per36' },
};

/** The stat columns each group shows after Games and Minutes, as [column, header]. */
export const BBALL_ALL_TIME_COLUMNS: Record<BballAllTimeGroup, [string, string][]> = {
    totals: [['pts', 'Pts'], ['reb', 'Reb'], ['ast', 'Ast']],
    per_game: [['pts_pg', 'Pts/G'], ['reb_pg', 'Reb/G'], ['ast_pg', 'Ast/G']],
    per36: [['pts_per36', 'Pts/36'], ['reb_per36', 'Reb/36'], ['ast_per36', 'Ast/36']],
};

/** A rate board: sdv-db leaves its value null under BBALL_CAREER_MIN_MINUTES, so the board ranks only careers past it. */
// an unknown category is no rate board (every caller whitelists first, but a new one should not get the games floor)
export const isBballRateCategory = (category: string): boolean => {
    const group = Object.hasOwn(BBALL_ALL_TIME_CATEGORIES, category) ? BBALL_ALL_TIME_CATEGORIES[category].group : undefined;
    return group !== undefined && group !== 'totals';
};

export const isBballAllTimeCategory = (category: string | undefined): category is string =>
    !!category && Object.hasOwn(BBALL_ALL_TIME_CATEGORIES, category);

const PATH_RE = /^\/(nba|wnba|mbb|wbb)\/all-time(\/|$)/;

/** The league of a basketball all-time path (the whole /<league>/all-time namespace the flag gates), or null. */
export function bballAllTimeLeague(pathname: string): BasketballLeague | null {
    return (PATH_RE.exec(pathname)?.[1] as BasketballLeague | undefined) ?? null;
}

const BOARD_RE = /^\/(nba|wnba|mbb|wbb)\/all-time\/players\/([a-z0-9_]+)\/?$/;

/**
 * The league of a basketball all-time board that exists (a whitelisted category), or null. The Plus gate sells only
 * these: any other path in the namespace is the site's 404 for everyone, never a redirect to the Plus card.
 */
export function bballAllTimeBoardLeague(pathname: string): BasketballLeague | null {
    const m = BOARD_RE.exec(pathname);
    return m && isBballAllTimeCategory(m[2]) ? m[1] as BasketballLeague : null;
}

/**
 * The career games a rate board also asks for (`games__gte`), per league: 500 minutes alone lets a one-season college
 * fragment lead men's points per game (32 games). About five NBA seasons, three WNBA seasons, two college seasons.
 */
export const BBALL_RATE_MIN_GAMES: Record<BasketballLeague, number> = { nba: 400, wnba: 100, mbb: 60, wbb: 60 };

/**
 * What a league's careers cover: the seasons the season box table holds, from the live table's earliest `first_season`
 * (checked 2026-12-12: NBA 2002, WNBA 2003, MBB 2003, WBB 2014).
 */
export const BBALL_ALL_TIME_SCOPE: Record<BasketballLeague, string> = {
    nba: 'Regular season games from 2001-02 on. ESPN files the All-Star and Rising Stars games as regular season, so they count.',
    wnba: 'Regular season games from 2003 on. ESPN files the All-Star Game as regular season, so it counts.',
    mbb: 'Every game, postseason included, from 2002-03 on.',
    wbb: 'Every game, postseason included, from 2013-14 on.',
};

/** The first season (its END year) each league's careers start from, for the page's subtitle. */
export const BBALL_ALL_TIME_FIRST: Record<BasketballLeague, number> = { nba: 2002, wnba: 2003, mbb: 2003, wbb: 2014 };
