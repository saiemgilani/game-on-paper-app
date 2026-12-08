/**
 * Workers Caching policy for the basketball pages, the way routes/player.ts owns the football
 * player page's: the loaders set it, because by the time a component's reads settle the
 * response headers are gone. A degraded or missing page is never cached (a header-less 200
 * would be held ~2 h by the heuristic), so opting out is explicit.
 */
import type { AstroGlobal } from 'astro';
import { LEAGUES, type BasketballLeague, type League } from '../../utils/league';

/** Season-level pages follow the nightly ingest; tagged so /admin/api/purge-game?tags=<league> clears them. */
export const seasonCache = (league: BasketballLeague) => ({ maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: [league] });
/** A player's or team's page: the football player page's policy (the game finder's too, any league). */
export const playerCache = (league: League) => ({ maxAge: 60 * 60, swr: 6 * 60 * 60, tags: [league] });

/** The request's cache decision so far, keyed by its locals (one object per request): false once it was made uncacheable. */
const decided = new WeakMap<object, { maxAge: number; swr?: number } | false>();

/**
 * Astro's cache.set keeps the last defined maxAge and swr (tags accumulate), and any set but false re-enables a disabled cache. A loader's
 * panels each set the policy, so a later panel's season window would undo an earlier failed read's uncacheable, or lengthen a shorter hold.
 * Here an uncacheable decision sticks for the request, and the shortest hold so far wins whole: its maxAge and its swr. A winner with no
 * swr sends 0, because cache.set would otherwise keep another set's swr and serve the shorter hold stale for that long.
 */
export function setCache(Astro: AstroGlobal, config: { maxAge: number; swr?: number; tags: string[] } | false): void {
    const key: object = (Astro as any).locals ?? Astro;
    const prior = decided.get(key);
    if (config !== false && prior !== undefined) {
        if (prior === false) return;
        // equal maxAge: the smaller swr, so the result does not depend on which panel's read settled last
        const win = config.maxAge !== prior.maxAge ? (config.maxAge < prior.maxAge ? config : prior)
            : ((config.swr ?? 0) <= (prior.swr ?? 0) ? config : prior);
        config = { ...config, maxAge: win.maxAge, swr: win.swr ?? 0 };
    }
    decided.set(key, config === false ? false : { maxAge: config.maxAge, swr: config.swr });
    try { (Astro as any).cache?.set(config); } catch { /* cache provider absent in dev */ }
}

export function uncacheable(Astro: AstroGlobal): void {
    setCache(Astro, false);
    try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
}

/** The answer to a Data API read that failed: a 503 monitoring can see, never a 404. */
export const unavailable = (league: League, message = `${LEAGUES[league].shortName} shot data is temporarily unavailable. Please try again shortly.`): Response => new Response(
    message,
    { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } },
);
