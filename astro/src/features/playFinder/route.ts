/**
 * Page-side step of Play Finder (`/pro/plays`): the search from the URL (filters.ts), the team's season from the Data API
 * (data.ts), the matching plays. No team, no read: the page shows the form. The page is Pro's, so it is never cached; the
 * API's answer is (data.ts), so paging and changing a filter ask it nothing.
 */
import type { AstroGlobal } from 'astro';
import { finderLimited, finderSetup } from '../seasonFinder/route';
import type { FinderTeam } from '../gameFinder/route';
import { uncacheable } from '../../routes/basketball/cache';
import { setNoindex } from '../../utils/seo';
import { teamSeasonPlays } from './data';
import { findPlays, opponentOf, parsePlayFilter, playLeague, playersOf, PLAY_ROWS, type FinderSide, type FoundPlay, type PlayFilter } from './filters';

export const PLAY_FINDER_PATH = '/pro/plays';

export interface PlayFinderResult {
    found: FoundPlay[];
    /** this page of them */
    rows: FoundPlay[];
    pages: number;
    /** the team's finished games, and how many of them have no plays */
    games: number;
    empty: number;
    opponents: FinderSide[];
    players: string[];
    /** the API did not answer: the last answer it gave */
    stale: boolean;
}
export interface PlayFinderPrep {
    filter: PlayFilter;
    teams: FinderTeam[];
    seasons: readonly number[];
    current: number;
    /** null: no team chosen, or the read failed (see problem) */
    result: PlayFinderResult | null;
    problem: 'limited' | 'unavailable' | null;
}

export async function preparePlayFinder(Astro: AstroGlobal): Promise<PlayFinderPrep> {
    uncacheable(Astro);
    setNoindex(Astro);
    const params = Astro.url.searchParams;
    const league = playLeague(params);
    // the seasons and teams the team finder offers: the same leagues, the same first seasons
    const { options, teams, current } = finderSetup('team', league);
    const filter = parsePlayFilter(params, options);
    const page = { filter, teams, seasons: options.seasons, current, result: null, problem: null };
    if (filter.team === null) return page;
    const failed = (problem: 'limited' | 'unavailable', status: number): PlayFinderPrep => {
        Astro.response.status = status;
        Astro.response.headers.set('Retry-After', '60');
        return { ...page, problem };
    };
    if (await finderLimited(Astro.request.headers, Astro.locals.pro?.email)) return failed('limited', 429);
    try {
        const { data: games, stale } = await teamSeasonPlays(league, filter.season, filter.team, current);
        const { team } = filter;
        const found = findPlays(games, team, filter);
        const pages = Math.max(1, Math.ceil(found.length / PLAY_ROWS));
        filter.page = Math.min(filter.page, pages);
        const opponents = [...new Map(games.map((g) => opponentOf(g, team)).map((o) => [o.id, o])).values()].sort((a, b) => a.name.localeCompare(b.name));
        return {
            ...page,
            result: {
                found, rows: found.slice((filter.page - 1) * PLAY_ROWS, filter.page * PLAY_ROWS), pages,
                games: games.length, empty: games.filter((g) => g.plays.length === 0).length,
                opponents, players: playersOf(games, team, filter.side), stale,
            },
        };
    } catch (e) {
        console.error(`play finder ${league}: ${e}`);
        return failed('unavailable', 503);
    }
}
