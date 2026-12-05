/**
 * Workers Caching policy for the basketball pages, the way routes/player.ts owns the football
 * player page's: the loaders set it, because by the time a component's reads settle the
 * response headers are gone. A degraded or missing page is never cached (a header-less 200
 * would be held ~2 h by the heuristic), so opting out is explicit.
 */
import type { AstroGlobal } from 'astro';
import { LEAGUES, type BasketballLeague } from '../../utils/league';

/** Season-level pages follow the nightly ingest; tagged so /admin/api/purge-game?tags=<league> clears them. */
export const seasonCache = (league: BasketballLeague) => ({ maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: [league] });
/** A player's or team's page: the football player page's policy. */
export const playerCache = (league: BasketballLeague) => ({ maxAge: 60 * 60, swr: 6 * 60 * 60, tags: [league] });

/** The request's cache decision so far, keyed by its locals (one object per request): false once it was made uncacheable. */
const decided = new WeakMap<object, number | false>();

/**
 * Astro's cache.set keeps the last maxAge and swr (tags accumulate), and any set but false re-enables a disabled cache. A loader's panels each set the
 * policy, so a later panel's season window would undo an earlier failed read's uncacheable, or lengthen a shorter hold.
 * Here an uncacheable decision sticks for the request, and a later set keeps the shortest maxAge so far.
 */
export function setCache(Astro: AstroGlobal, config: { maxAge: number; swr?: number; tags: string[] } | false): void {
    const key: object = (Astro as any).locals ?? Astro;
    const prior = decided.get(key);
    if (config !== false) {
        if (prior === false) return;
        if (prior !== undefined && !(config.maxAge <= prior)) config = { ...config, maxAge: prior };
    }
    decided.set(key, config === false ? false : config.maxAge);
    try { (Astro as any).cache?.set(config); } catch { /* cache provider absent in dev */ }
}

export function uncacheable(Astro: AstroGlobal): void {
    setCache(Astro, false);
    try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
}

/** The answer to a Data API read that failed: a 503 monitoring can see, never a 404. */
export const unavailable = (league: BasketballLeague, message = `${LEAGUES[league].shortName} shot data is temporarily unavailable. Please try again shortly.`): Response => new Response(
    message,
    { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } },
);
