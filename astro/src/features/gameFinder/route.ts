/**
 * Page-side step of the game finder (BB-G57; every league, ACC-2026-0355, behind 'game-finder'): `/games/find` (college
 * football), `/nfl/games/find` and `/<nba|wnba|mbb|wbb>/games/find`. The filter from the URL (features/gameFinder/filters.ts), then one read
 * of sdv-db's game finder (features/gameFinder/data.ts). The totals, the games-per-player (team, coach) counts and the rows are the
 * producer's (rule B6); nothing is counted here. No threshold, no read: the page shows the form. While 'gop-plus' is on it is a
 * Plus page (utils/plus.ts isGameFinderPage): the middleware sends a viewer without Plus to the Plus card before this runs.
 */
import type { AstroGlobal } from 'astro';
import { retrieveGameFinder, type FinderBody } from './data';
import { isFeatureEnabled } from '../../utils/features';
import { finderHref, finderQuery, isSearch, parseFinder, type FinderFilter } from './filters';
import { setNoindex } from '../../utils/seo';
import { isBasketball, LEAGUES, type League } from '../../utils/league';
import { retrieveAllTeams } from '../../utils/teams';
import { cleanTextForTeam } from '../../utils/misc';
import { BASKETBALL } from '../../basketball/config';
import { MBB_OTHER_DI } from '../../nba/data/mbbTeams';
import { WBB_OTHER_DI } from '../../nba/data/wbbTeams';
import { playerCache, setCache, uncacheable } from '../../routes/basketball/cache';

export interface FinderTeam { id: number; name: string }

/**
 * The Team and Opponent selects (BB-G63): the league's static team list, ESPN-keyed as the route's team_id is (basketball's
 * team data, football's team index), name-sorted. ponytail: current names; a team that has since moved is its new name.
 */
export function finderTeams(league: League): FinderTeam[] {
    // college basketball adds the programs that have left D-I since 2003 (the finder covers their seasons)
    const departed = league === 'mbb' ? MBB_OTHER_DI : league === 'wbb' ? WBB_OTHER_DI : [];
    const teams = isBasketball(league)
        ? [...BASKETBALL[league].teams.all, ...departed.map((o) => o.team)].map((t) => ({ id: t.espn_id, name: t.name }))
        : retrieveAllTeams(league).map((t) => ({ id: t.team_id, name: t.name }));
    // the meme-list team is lowercased wherever it is named, as in the page's rows
    return teams.map((t) => ({ ...t, name: cleanTextForTeam(t.name, t.id) })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The first season the selects offer: the ESPN box releases' start for the pro leagues (the game pages' 2002 backfill floor);
 * college football's seasons start at 2004, its box's first. ponytail: one floor for every league; a season the boxes don't
 * hold answers "no games", never an error.
 */
const FINDER_FIRST_SEASON = 2002;

export interface GameFinderParams {
    league: League;
    seasons: number[];
    current: number;
    teams: FinderTeam[];
    filter: FinderFilter;
    /** null: no threshold or sort yet, so no read */
    body: FinderBody | null;
    /** the Data API does not answer a search by round yet: the form with a note, no results */
    noRounds?: boolean;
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
    const teams = finderTeams(league);
    const filter = parseFinder(Astro.url.searchParams, seasons, current, league, teams.map((t) => t.id));
    // the bare finder (the form) is a page; every filtered search is a query over the game logs, and its
    // permutations are endless: indexed, they are thin near-duplicates of each other
    if (finderHref(Astro.url.pathname, filter, current).includes('?')) setNoindex(Astro);
    if (!isSearch(filter)) {
        setCache(Astro, playerCache(league));
        return { league, seasons, current, teams, filter, body: null };
    }
    let body: FinderBody;
    try {
        body = await retrieveGameFinder(league, finderQuery(filter));
    } catch (e) {
        // ponytail: an API deployed before sdv-db's `round` filter answers 400 to it. Drop this branch once that is live.
        if (filter.round && roundUnavailable(e)) {
            uncacheable(Astro);
            return { league, seasons, current, teams, filter, body: null, noRounds: true };
        }
        console.error(`ERROR while loading the ${league} game finder: ${e instanceof Error && 'status' in e ? e.status : 'request failed'}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    setCache(Astro, playerCache(league));
    return { league, seasons, current, teams, filter, body };
}

function roundUnavailable(error: unknown): boolean {
    if (!(error instanceof Error) || !('status' in error) || error.status !== 400) return false;
    try {
        return JSON.parse(error.message)?.detail === "unknown parameter 'round'";
    } catch {
        return false;
    }
}
