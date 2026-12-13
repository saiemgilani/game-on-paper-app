// 'pwa' (NM-0385): what the server tells public/sw.js. The worker keeps a copy of a page only when its response carries
// OFFLINE_HEADER, and reads that copy only when the network fails, so this header is the whole of its page policy.
import { isFeatureEnabled } from './features';

export const OFFLINE_HEADER = 'X-GOP-Offline';

/** a final game's hold (utils/config.ts getGameCacheConfig, routes/basketball/game.ts finalCache): a year */
const FINAL_MAX_AGE = 60 * 60 * 24 * 7 * 52;

/**
 * A settled final: the render's cache decision is still a final's full year. Any hold a route or panel adds (a failed
 * read's uncacheable, a pregame or an unsettled-rank hold, a season window) only shortens it or clears the tags, so a
 * page with anything still landing never qualifies.
 */
export function isSettledFinal(options: { maxAge?: number; tags?: string[] } | undefined): boolean {
    return !!options?.tags?.includes('game-completed') && (options.maxAge ?? 0) >= FINAL_MAX_AGE;
}

/**
 * Marks a settled final's page for offline reading. It reads Astro's cache decision when the middleware gets the
 * response, the same decision Workers Caching applies, so the worker keeps exactly what the edge keeps for a year.
 * Never a per-viewer render (`perViewer`: middleware.ts isPerViewerRender, the rule withPreviewCacheGuard keeps out of
 * Workers Caching: an admin's, a Plus or Pro subscriber's). A preview render is marked, so the preview exercises it.
 * Flag off: the response is untouched.
 */
export function markOfflineFinal(context: { locals: App.Locals; cache?: { options?: { maxAge?: number; tags?: string[] } } }, response: Response, perViewer: boolean): Response {
    if (perViewer || !isFeatureEnabled('pwa', context.locals)) return response;
    if (response.status !== 200 || !(response.headers.get('content-type') ?? '').startsWith('text/html')) return response;
    if (isSettledFinal(context.cache?.options)) response.headers.set(OFFLINE_HEADER, 'final');
    return response;
}
