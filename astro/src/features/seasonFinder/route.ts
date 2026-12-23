/**
 * Page-side step of the season finders (ACC-2026-0373): Season Finder (`/search/seasons`, players, 'season-finder-v2') and Team
 * Season Finder (`/search/team-seasons`, 'team-season-finder'), each with an /nfl twin. The search comes from the URL
 * (filters.ts), the rows from sdv-db's GraphQL API (data.ts). No search, no read: the page shows the form. While 'gop-plus' is
 * on both are Plus pages (utils/plus.ts): the middleware sends a viewer without Plus to the Plus card before this runs.
 * The same options and limiter serve the CSV routes (pages/plus/export/[league]/*-seasons.csv.ts through csv.ts).
 */
import { env } from 'cloudflare:workers';
import type { AstroGlobal } from 'astro';
import { isFeatureEnabled } from '../../utils/features';
import { LEAGUES } from '../../utils/league';
import { setNoindex } from '../../utils/seo';
import { clientIp, rateKey } from '../../utils/telemetry';
import { playerCache, setCache, uncacheable } from '../../routes/basketball/cache';
import { finderTeams, type FinderTeam } from '../gameFinder/route';
import { runSeasonFinder, type FinderResult } from './data';
import { isSearch, parseSeasonFinder, seasonFinderSearch, type FinderKind, type FinderLeague, type FinderOptions, type SeasonFinderFilter } from './filters';

export const FINDER_FLAG = { player: 'season-finder-v2', team: 'team-season-finder' } as const;
/** The first season the API's season tables hold. */
const FIRST_SEASON: Record<FinderLeague, number> = { cfb: 2004, nfl: 2002 };

export interface FinderSetup { options: FinderOptions; teams: FinderTeam[]; current: number }

export function finderSetup(kind: FinderKind, league: FinderLeague): FinderSetup {
    const seasons = LEAGUES[league].seasons.filter((s) => s >= FIRST_SEASON[league]);
    const teams = finderTeams(league);
    return { options: { kind, league, seasons, teamIds: teams.map((t) => t.id) }, teams, current: seasons[seasons.length - 1] };
}

let warnedNoLimiter = false;
/**
 * Whether this visitor is over 30 searches a minute (FINDER_RATE, wrangler.jsonc), pages and CSVs together: per subscriber, or
 * per address while the finder has no sign-in in front of it. A missing binding or a limiter error lets the search through.
 */
export async function finderLimited(headers: Headers, email: string | undefined): Promise<boolean> {
    const rate = (env as unknown as { FINDER_RATE?: RateLimit }).FINDER_RATE;
    if (!rate) {
        if (!warnedNoLimiter) { warnedNoLimiter = true; console.warn('FINDER_RATE binding missing: finder searches are not rate limited'); }
        return false;
    }
    const ip = clientIp(headers);
    const who = email ?? (ip ? rateKey(ip) : null);
    if (!who) return false;
    try { return !(await rate.limit({ key: `finder:${who}` })).success; }
    catch (e) { console.warn(`finder limiter failed open: ${e}`); return false; }
}

export interface SeasonFinderPrep extends FinderSetup {
    filter: SeasonFinderFilter;
    /** the search's own shortest query, '' for the bare form */
    search: string;
    /** null: nothing was searched (or the read failed, see problem) */
    result: FinderResult | null;
    /** why a search has no answer: over the rate limit, or the API did not answer */
    problem: 'limited' | 'unavailable' | null;
}

export async function prepareSeasonFinder(Astro: AstroGlobal, kind: FinderKind, league: FinderLeague): Promise<{ notFound: true } | SeasonFinderPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled(FINDER_FLAG[kind], Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const setup = finderSetup(kind, league);
    const filter = parseSeasonFinder(Astro.url.searchParams, setup.options);
    const search = seasonFinderSearch(filter, setup.options);
    // the bare form is a page; the searches are endless near-duplicates of each other
    if (search) setNoindex(Astro);
    const page = { ...setup, filter, search, result: null, problem: null };
    if (!isSearch(filter, setup.options.seasons)) {
        setCache(Astro, playerCache(league));
        return page;
    }
    const failed = (problem: 'limited' | 'unavailable', status: number): SeasonFinderPrep => {
        uncacheable(Astro);
        Astro.response.status = status;
        Astro.response.headers.set('Retry-After', '60');
        return { ...page, problem };
    };
    if (await finderLimited(Astro.request.headers, Astro.locals.plus?.email)) return failed('limited', 429);
    let result: FinderResult;
    try {
        result = await runSeasonFinder(filter, { kind, league, current: setup.current });
    } catch (e) {
        console.error(`season finder ${league} ${kind}: ${e}`);
        return failed('unavailable', 503);
    }
    // an earlier answer stands in while the API is down: the next request should ask again
    if (result.stale) uncacheable(Astro);
    else setCache(Astro, playerCache(league));
    return { ...page, result };
}
