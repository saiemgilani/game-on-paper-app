/**
 * The standings page's read and its Workers Caching policy, done in the page's frontmatter. Set from
 * StandingsRoute, after its own await, the cache.set landed after the response headers were built (a streamed
 * render copies them once the page frontmatter settles), so /standings and /nfl/standings were never cached.
 */
import type { AstroGlobal } from 'astro';
import type { League } from '../utils/league';
import { loadStandings, type StandingsGroup } from '../utils/standings';
import { uncacheable } from './player';

/** An hour, and two more stale: standings move during a slate. */
export const standingsCache = (league: League) => ({ maxAge: 3600, swr: 7200, tags: [`standings-${league}`] });

/** Every conference's (or division's) standings; an empty list (the read failed) is never cached, like /rankings. */
export async function prepareStandings(Astro: AstroGlobal, league: League): Promise<StandingsGroup[]> {
    const conferences = await loadStandings(league);
    if (conferences.length > 0) {
        try { (Astro as any).cache?.set(standingsCache(league)); } catch { /* cache provider absent in dev */ }
    } else {
        uncacheable(Astro);
    }
    return conferences;
}
