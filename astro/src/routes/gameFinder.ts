/**
 * Page-side step of the game finder (BB-G57; every league, ACC-2026-0355, behind 'game-finder'): `/games/find` (college
 * football), `/nfl/games/find` and `/<nba|wnba|mbb|wbb>/games/find`. The filter from the URL (utils/gameFinder.ts), then one read
 * of sdv-db's game finder (resources/gameFinder.ts). The totals, the games-per-player (team, coach) counts and the rows are the
 * producer's (rule B6); nothing is counted here. No threshold, no read: the page shows the form. While 'gop-plus' is on it is a
 * Plus page (utils/plus.ts isGameFinderPage): the middleware sends a viewer without Plus to the Plus card before this runs.
 */
import type { AstroGlobal } from 'astro';
import { retrieveGameFinder, type FinderBody } from '../resources/gameFinder';
import { isFeatureEnabled } from '../utils/features';
import { finderHref, finderQuery, parseFinder, type FinderFilter } from '../utils/gameFinder';
import { setNoindex } from '../utils/seo';
import { LEAGUES, type League } from '../utils/league';
import { playerCache, setCache, uncacheable } from './basketball/cache';

/**
 * The first season the selects offer: the ESPN box releases' start for the pro leagues (the game pages' 2002 backfill floor);
 * college football's seasons start at 2004, its box's first. ponytail: one floor for every league; a season the boxes don't
 * hold answers "no games", never an error.
 */
export const FINDER_FIRST_SEASON = 2002;

export interface GameFinderParams {
    league: League;
    seasons: number[];
    current: number;
    filter: FinderFilter;
    /** null: no threshold yet, so no read */
    body: FinderBody | null;
}

export type GameFinderPrep = { notFound: true } | { unavailable: true } | GameFinderParams;

export async function prepareGameFinder(Astro: AstroGlobal, league: League): Promise<GameFinderPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('game-finder', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const seasons = LEAGUES[league].seasons.filter((s) => s >= FINDER_FIRST_SEASON);
    const current = seasons[seasons.length - 1];
    const filter = parseFinder(Astro.url.searchParams, seasons, current, league);
    // the bare finder (the form) is a page; every filtered search is a query over the game logs, and its
    // permutations are endless: indexed, they are thin near-duplicates of each other
    if (finderHref(Astro.url.pathname, filter, current).includes('?')) setNoindex(Astro);
    if (Object.keys(filter.stats).length === 0) {
        setCache(Astro, playerCache(league));
        return { league, seasons, current, filter, body: null };
    }
    let body: FinderBody;
    try {
        body = await retrieveGameFinder(league, finderQuery(filter));
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} game finder: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    setCache(Astro, playerCache(league));
    return { league, seasons, current, filter, body };
}
