import type { APIContext } from 'astro';
import { isFeatureEnabled } from './features';
import { isProPath } from './pro';
import { isPlusGatedPage, isPlusPath, isSharedSignInPath, plusNextCookie } from './plus';
import { PREVIEW_LINK_PARAM, PREVIEW_PATH_PREFIX } from './preview';
import { PAGE_CACHE_TAG } from './pageCacheTag';
import { markOfflineFinal } from './pwa';
import { withPreviewCsp } from './securityHeaders';

// Only presence matters here. Policy decisions never require a full customer or execution context.
type ViewerContext = {
  locals?: Pick<App.Locals, 'preview' | 'flagOverrides' | 'adminAuthed' | 'viewAs'> & { plus?: unknown; pro?: unknown };
};
type CacheContext = ViewerContext & {
  request: Pick<Request, 'url'>;
  cache?: { set(value: false | { tags: string[] }): void; options?: { maxAge?: number } | null };
};

// Disable per-viewer caching before tagging cacheable HTML. Run this on both telemetry paths.
export function finalizePage(context: APIContext, response: Response, url: URL, next: string | null): Response {
  const offline = markOfflineFinal(context, response, isPerViewerRender(context, url));
  const guarded = withPreviewCsp(context.locals, withPreviewCacheGuard(context, offline));
  return withPlusTeaserNext(withFontPreload(withPageCacheTag(context, guarded)), next, url);
}

/** A teaser render (middleware's Plus gate, 'plus-teasers') remembers its page like the redirect it replaces. */
function withPlusTeaserNext(response: Response, next: string | null, url: URL): Response {
  if (next) response.headers.append('Set-Cookie', plusNextCookie(next, url));
  return response;
}

/**
 * Tag a cacheable HTML response with PAGE_CACHE_TAG (utils/pageCacheTag.ts), so one purge reaches every cached
 * Header. Only one the page already made cacheable (a maxAge from its own cache.set or a route rule): a tag on its
 * own makes Astro emit cache headers, which would cache a page that chose not to be. Runs after
 * withPreviewCacheGuard, whose set(false) clears the options, so a preview or admin render stays uncached. Astro
 * applies the cache headers after the middleware returns, so the tag lands with them.
 * Rendering streams, so this sees a cache.set made in the page's frontmatter, an endpoint or a route rule, but
 * not one a child component makes after awaiting I/O: that set lands after the headers are built, and the page is
 * not cached at all, so keep a page's reads and its cache policy in its frontmatter (routes/standings.ts,
 * routes/leaderboards.ts prepareWeekRead, routes/scoreboard.ts prepareSlate). An uncached page holds no stale Header.
 */
export function withPageCacheTag(context: Pick<CacheContext, 'cache'>, response: Response): Response {
  if (!(response.headers.get('content-type') ?? '').startsWith('text/html')) return response;
  try {
    const cache = context.cache;
    if (cache?.options?.maxAge !== undefined) cache.set({ tags: [PAGE_CACHE_TAG] });
  } catch {
    /* cache provider absent in dev and tests */
  }
  return response;
}

// Chivo (headings and tables) arrives after first paint on a phone unless it is fetched alongside the
// stylesheets; text laid out before it lands re-wraps when it does, and a heading or row on the edge of
// a line moves everything below it (phone CLS 0.02-0.15 on the boards). A preload sent as a Link header
// starts both faces with the HTML and leaves every page's markup as it was. It rides on what this Worker
// renders: prerendered pages (the changelog) never pass through here, and a page already in
// Workers Caching gets it once that copy expires or is purged. crossorigin: fonts are fetched in CORS mode,
// so the preload must be too or the browser fetches each face twice. Bold is preloaded too: every board's
// table headers and names are set in it.
export const FONT_PRELOAD_LINK = [
  '</assets/fonts/chivo/Chivo-Regular.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
  '</assets/fonts/chivo/Chivo-Bold.woff2>; rel=preload; as=font; type="font/woff2"; crossorigin',
].join(', ');

export function withFontPreload(response: Response): Response {
  if (!(response.headers.get('content-type') ?? '').startsWith('text/html')) return response;
  try {
    response.headers.append('Link', FONT_PRELOAD_LINK);
  } catch {
    /* an immutable response (a redirect, a passthrough fetch) keeps its headers */
  }
  return response;
}

// A previewing admin's render must never enter Workers Caching. set(false)
// alone emits no header (heuristic 2h cache -- see 311d80e); no-store is the
// explicit opt-out, and cache.set(false) after render wins over any options
// the page itself accumulated.

/**
 * A render for one viewer, or of a path that is always per viewer: never shared from Workers Caching, never kept by the
 * 'pwa' service worker (utils/pwa.ts markOfflineFinal). The preview state is withPreviewCacheGuard's own test, not this.
 */
export function isPerViewerRender(context: ViewerContext, url: URL): boolean {
  // An authenticated admin's render carries the admin tools and may have had
  // its flag state overridden per request (?admin_view=live renders the public page
  // while locals.preview is false), so the preview test alone does not cover
  // it. A cached copy would reach the wrong viewer.
  // A ?preview_key= URL must never produce a cacheable response under any
  // path: the redeem intercepts these before render, but if that ever
  // regresses, this keeps a keyed URL out of Workers Caching entirely.
  // Pro and Plus pages, /account and the billing routes are per subscriber, and a HIT would skip the entitlement check.
  return context.locals?.adminAuthed === true || url.pathname.startsWith('/admin')
      || url.searchParams.has(PREVIEW_LINK_PARAM) || isProPath(url.pathname) || isPlusPath(url.pathname)
      || (isPlusGatedPage(url.pathname, context.locals, url.searchParams) && isFeatureEnabled('gop-plus', context.locals))
      // a page rendered for a Plus viewer may carry the basketball depth sections (BBALL_PLUS_FLAGS), and one rendered for
      // a Pro viewer the Pro game-page panels (BBALL_PRO_FLAGS, NFL_PRO_FLAGS): never shared
      || !!context.locals?.plus || !!context.locals?.pro
      // the preview switcher's render (utils/viewAs.ts), whoever it shows the page as
      || !!context.locals?.viewAs
      || /^\/(account(\/|$)|billing\/)/.test(url.pathname);
}

/** The subscriber's own pages: sign-in, account, billing and /plus. The Pro pages a buyer may read first (/pro, its methodology) are not. */
function isAccountPage(path: string): boolean {
  return isSharedSignInPath(path) || isPlusPath(path) || /^\/(account(\/|$)|billing\/)/.test(path);
}

export function withPreviewCacheGuard(context: CacheContext, response: Response): Response {
  const url = new URL(context.request.url);
  // Scoped to the preview state: once the flag is 'on' the span means the same
  // thing to everyone and these URLs become cacheable again.
  // Preview renders are per-viewer; /admin responses are authenticated. Either
  // way a cached copy would be served to the wrong audience on a HIT -- and a
  // HIT never runs the Worker, so the auth check would be skipped entirely.
  const isPreviewPath = url.pathname === PREVIEW_PATH_PREFIX || url.pathname.startsWith(PREVIEW_PATH_PREFIX + '/');
  if (context.locals?.preview === true || isPreviewPath || isPerViewerRender(context, url)) {
    try { context.cache?.set(false); } catch { /* cache provider absent in dev */ }
    // The owner matrix and its probes explicitly mark their responses private.
    // Preserve only that exact restriction. Always replace any cacheable policy.
    if (response.headers.get('Cache-Control') !== 'private, no-store')
      response.headers.set('Cache-Control', 'no-store');
    // the sign-in and account pages are nobody's search result, and some of their URLs carry a token
    if (isPreviewPath || isAccountPage(url.pathname)) response.headers.set('X-Robots-Tag', 'noindex');
  }
  return response;
}
