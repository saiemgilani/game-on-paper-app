import type { MiddlewareHandler } from 'astro';
import { defineMiddleware } from 'astro:middleware';
import { getSecret } from 'astro:env/server';
import { captureException } from '@sentry/cloudflare';
import {
  auditAdmin, createCollector, featureEvent, gopStorage, sendToIngest, clientIp, type GopCollector,
} from './utils/telemetry';
import { checkBasicAuth } from './resources/admin';
import {
  PREVIEW_COOKIE, PREVIEW_LINK_PARAM, PREVIEW_PATH_PREFIX, isPrerenderedPath, keepPreviewSurface, previewSetCookie,
  readCookie, sessionCookie, verifyPreviewCookie, verifyPreviewLink,
} from './utils/preview';
import { customerKey, hasProPanels, isOpenProPath, isProMbbPath, isProPath, proAllows } from './utils/pro';
import { plusViewer, proOddsViewer, proSessionEmail, readEntitlement } from './resources/pro';
import { isBasketballPath, isFootballPlayerPath, isPlusApiPath, isPlusGatedPage, isPlusPath, isSharedSignInPath, PLUS_NEXT_COOKIE, PLUS_NEXT_TTL_S, plusNextValue, plusTeaserPage, usageTeaserDefault } from './utils/plus';
import { ADMIN_COOKIE } from './utils/adminSession';
import { failBuckets, firstThrottleInWindow, loginIp, loginLocked, recordLoginFailure, resolveAdminCookie, serviceUser } from './utils/adminAuth';
import { applyAdminView, carryAdminParams, readAdminView } from './utils/adminView';
import { legacyCfbTarget, staleRedirectTarget } from './utils/legacyCfb';
import { FLAGS, hasPlusView, isFeatureEnabled, isFlagLive, isPlusLaunched } from './utils/features';
import { LEAGUES, PREFIXED_LEAGUES } from './utils/league';
import { sitePageCopy, sitePageEnabled, sitePagePath } from './utils/sitePages';
import { isCoachBoardPath } from './utils/coaches';
import { isAllTimePath, isPlayerPath } from './utils/players';
import { isStatSearchPath } from './utils/statSearch';
import { CHAMPIONS_FLAG, isChampionsPath } from './utils/champions';
import { FORM_FLAG, isFormPath } from './utils/form';
import { MULTIPLES_FLAG, isMultiplesPath } from './utils/multiples';
import { RANKINGS_FLAG } from './utils/rankings';
import { BBALL_SEASON_SEARCH_FLAG, bballSeasonSearchLeague } from './utils/bballSeasonSearch';
import { BBALL_ALL_TIME_FLAG, bballAllTimeLeague } from './utils/bballAllTime';
import { PREGAME_FLAG, predictionTrackerLeague } from './utils/predictions';
import { isConferenceLadderPath } from './utils/conferenceLadder';
import { isConferenceHubPath } from './utils/conferenceHub';
import { isNbaTeamCapPath } from './utils/nbaCap';
import { PAGE_CACHE_TAG } from './utils/pageCacheTag';
import { markOfflineFinal } from './utils/pwa';

const GAME_ID_RE = /\/game\/(\d+)/;

/** The Plus gates' entitlement check, every request (resources/pro.ts plusViewer: its KV rows held briefly per isolate).
 *  A KV failure is reported and reads as no entitlement. */
function readPlusViewer(cookieHeader: string | null) {
  return plusViewer(cookieHeader, getSecret('PRO_COOKIE_SECRET')).catch((err) => { captureException(err); return null; });
}

/**
 * The path Astro will route, in the URL parser's canonical spelling. Astro fully
 * decodes the pathname before matching a route (core/app/base.js
 * safeDecodePathname), while every gate below reads the raw url.pathname. Decoding
 * the same way here and redirecting to the canonical spelling makes every gate (admin,
 * feature flags, Pro) see exactly the path the router will match. null = malformed encoding.
 */
export function canonicalPath(pathname: string): string | null {
  let cur: string;
  try { cur = decodeURIComponent(pathname); } catch { return null; } // the raw path itself is malformed
  for (let i = 0; i < 3; i++) { // %2561 -> %61 -> a: decode until stable, like Astro
    let next: string;
    try { next = decodeURIComponent(cur); } catch { break; } // a literal % (from %25) ends decoding
    if (next === cur) break;
    cur = next;
  }
  // One leading slash: a decoded // or a backslash must never read as a host (protocol-relative Location).
  // Setting .pathname (not parsing a URL) keeps the rest of the path a path; a decoded ? or #
  // is re-encoded by the setter instead of starting a query or fragment.
  const u = new URL('http://x/');
  // the setter leaves a literal % as is, so escape it (else /a%25zz -> /a%zz, a 400 next hop)
  // Every run of slashes collapses too, as Astro's router does: the gates below must read the path it
  // renders (/preview/cfb//admin remapped to //admin, which passed the /admin check and rendered /admin).
  // The setter turns a backslash into a slash, so collapse its output, not its input.
  u.pathname = cur.replace(/^[/\\]+/, '/').replace(/%/g, '%25');
  u.pathname = u.pathname.replace(/\/{2,}/g, '/');
  return u.pathname;
}

// Include early exits (the owner login bounce, entitlement redirects and
// error responses) without treating them as successful page renders.
export const onRequest = defineMiddleware(async (context, next) => {
  const path = new URL(context.request.url).pathname;
  const response = await handleRequest(context, next);
  if (response && (path === PREVIEW_PATH_PREFIX || path.startsWith(PREVIEW_PATH_PREFIX + '/'))) {
    const version = getSecret('APP_VERSION');
    if (version && /^[a-f0-9]{40}-[0-9]+$/.test(version)) {
      const headers = new Headers(response.headers);
      headers.set('X-GOP-Preview-Version', version);
      headers.set('Cache-Control', 'no-store');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
  }
  return response;
});

const handleRequest = (async (context, next) => {
  const url = new URL(context.request.url);

  // Gates below compare url.pathname; make it the router's view first (see canonicalPath).
  if (url.pathname.includes('%') || url.pathname.includes('//')) {
    const canon = canonicalPath(url.pathname);
    if (canon === null) return new Response('Bad request', { status: 400, headers: { 'Cache-Control': 'no-store' } });
    if (canon !== url.pathname) {
      return new Response(null, { status: 308, headers: { Location: canon + url.search, 'Cache-Control': 'no-store' } });
    }
  }

  // Preview magic link: ?preview_key=<signed token> on any URL sets the
  // preview cookie and lands on the uncacheable /preview surface (the clean
  // URL is publicly cached, and a cache HIT never runs this middleware). One
  // click on any browser, no admin login. An invalid/expired token strips the
  // param and redirects to the PUBLIC path (no badge is the signal).
  // The redirect carries Set-Cookie, so it must never enter Workers Caching --
  // and this block runs FIRST, before the legacy /cfb redirects, because those
  // return 301s that forward the query string with no cache headers: a keyed
  // legacy URL would otherwise cache a redirect carrying the key (review on
  // #213). The key is stripped here in one hop no matter the URL shape.
  const linkToken = url.searchParams.get(PREVIEW_LINK_PARAM);
  if (linkToken !== null) {
    const clean = new URL(url);
    clean.searchParams.delete(PREVIEW_LINK_PARAM);
    // resolve legacy shapes now: /preview/* rewrites straight to routes, so a
    // legacy path would 404 inside the preview surface
    const cleanPath = legacyCfbTarget(clean.pathname) ?? staleRedirectTarget(clean.pathname) ?? clean.pathname;
    const secret = getSecret('ADMIN_PASS');
    const valid = !!secret && await verifyPreviewLink(linkToken, secret);
    // A valid link lands on the /preview/ surface, NOT the clean URL: the
    // clean URL is publicly cached, and a Workers Caching HIT never runs this
    // middleware -- the cookie would be ignored and the viewer would see the
    // public copy (exactly the reported bug). /preview/* is never cached.
    const headers = new Headers({
      Location: (valid ? PREVIEW_PATH_PREFIX : '') + cleanPath + clean.search,
      'Cache-Control': 'no-store',
    });
    if (valid && secret) {
      headers.append('Set-Cookie', await previewSetCookie(secret, url));
    }
    try { (context as any).cache?.set(false); } catch { /* cache provider absent in dev */ }
    return new Response(null, { status: 302, headers });
  }

  // The preview surface: /preview/<path> renders <path> with preview features
  // on, and is NEVER cached (path-based, like /admin -- see the guard below).
  // Cookie required: without one the viewer is bounced to the public path.
  // Cookie-based preview on normal URLs still works where the Worker runs
  // (cache misses, no-store pages); this surface is the one place it is
  // GUARANTEED to run, which is why the magic link and the badge live here.
  let previewRewrite: string | undefined;
  if (url.pathname === PREVIEW_PATH_PREFIX || url.pathname.startsWith(PREVIEW_PATH_PREFIX + '/')) {
    // one leading slash: /preview//evil.com must never redirect to the protocol-relative //evil.com
    const rest = '/' + url.pathname.slice(PREVIEW_PATH_PREFIX.length).replace(/^\/+/, '');
    // collapsed again after the remaps, so no check below reads a path the router would read differently
    const target = (legacyCfbTarget(rest) ?? staleRedirectTarget(rest) ?? rest).replace(/\/{2,}/g, '/');
    // Never rewrite into /admin: the admin auth gate below checks the ORIGINAL
    // pathname, so a rewrite would carry a view-only preview cookie past it
    // (Sourcery on #217). Nested /preview is not a route either; both bounce
    // out to be handled -- and authenticated -- as themselves.
    // A prerendered page goes out to its public URL too: there is no server route to rewrite
    // into (the rewrite answered 500), and its build-time render has no preview state to show.
    if (target.startsWith('/admin') || target.startsWith(PREVIEW_PATH_PREFIX) || isPrerenderedPath(target)) {
      return context.redirect(target + url.search, 302);
    }
    const cookieOk = await verifyPreviewCookie(
      readCookie(context.request.headers.get('cookie'), PREVIEW_COOKIE), getSecret('ADMIN_PASS'));
    if (!cookieOk) {
      return context.redirect(target + url.search, 302);
    }
    context.locals.preview = true;
    previewRewrite = target + url.search;
  }


  // Legacy /cfb/* URLs, handled before routing so every historical link lands.
  // These were pointed at /index by the redirects map, which is not a route.
  const legacy = legacyCfbTarget(url.pathname);
  if (legacy) {
    return context.redirect(legacy + url.search, 301);
  }

  // Browsers cached the OLD broken 301s permanently, so they still resolve
  // /cfb/ to /index and /cfb/game/<id> to /game/<id>/index.html without ever
  // asking us again. Those targets have to work or those visitors stay 404'd.
  const stale = staleRedirectTarget(url.pathname);
  if (stale) {
    return context.redirect(stale + url.search, 301);
  }

  // Admin preview mode: a valid signed cookie renders 'preview'-state features
  // (utils/features.ts) on public pages. Verified once here; pages read
  // locals.preview. The response is then forced uncacheable below -- a preview
  // variant in Workers Caching would be served to everyone.
  const previewCookie = readCookie(context.request.headers.get('cookie'), PREVIEW_COOKIE);
  if (previewCookie) {
    context.locals.preview = await verifyPreviewCookie(previewCookie, getSecret('ADMIN_PASS'));
  }

  // Admin session, on EVERY path -- not just /admin. The game page's admin
  // tools (utils/adminView.ts) need to know who is asking, and the answer has
  // to be settled before the namespace gates below read isFeatureEnabled.
  // Only a request that actually carries the cookie pays for the HMAC (and, for a
  // named account, one KV read of its revocation counter: utils/adminAuth.ts).
  const adminCookie = readCookie(context.request.headers.get('cookie'), ADMIN_COOKIE);
  if (adminCookie) {
    const session = await resolveAdminCookie(adminCookie);
    context.locals.adminAuthed = session.authed;
    if (session.user) context.locals.adminUser = session.user;
    if (session.pending) context.locals.adminPending = session.pending;
  }
  // ...and only then may ?admin_view= / ?flags= move the flag state for this one
  // request. For everyone else those parameters are never read, so the render,
  // the API request and the cache key are byte-for-byte today's.
  if (context.locals.adminAuthed === true) {
    applyAdminView(url, context.locals);
    // A signed-in admin reads Plus boards and sections whole, as a Plus viewer does, so the team can check them
    // (Plus gate below, features.ts hasPlusView); ?admin_view=live is the anonymous page, teasers included.
    // An admin's render is no-store and skips Workers Caching already (withPreviewCacheGuard, cacheKey.ts skipsCache).
    context.locals.adminPlus = readAdminView(url.searchParams) !== 'live';
  }

  // The NFL surface is a 'preview' feature (utils/features.ts). The explicit
  // pages/nfl/** tree is reached only by a viewer holding the preview cookie --
  // via /preview/nfl/... (previewRewrite) or the cookie on the public URL, which
  // withPreviewCacheGuard keeps out of Workers Caching. Everyone else gets the
  // site's 404, cacheable like any other. An access gate on a namespace, the
  // same job the /admin block does below -- not a route rewrite: the URL and
  // the page file stay one-to-one.
  const effectivePath = previewRewrite ? new URL(previewRewrite, url).pathname : url.pathname;
  // Each prefixed league (the NFL, every basketball league) is its own 'preview' namespace, gated by the
  // flag named after its slug: a viewer without access gets the site's 404 for the whole prefix.
  for (const lg of PREFIXED_LEAGUES) {
    const prefix = LEAGUES[lg].urlPrefix;
    if ((effectivePath === prefix || effectivePath.startsWith(prefix + '/')) && !isFeatureEnabled(lg, context.locals)) {
      previewRewrite = '/404';
    }
  }
  // A league's copy of a page the site shares (/nfl/pricing; utils/sitePages.ts) answers to that page's gates below.
  // A basketball league's copies also wait on 'bball-site-pages', the NFL's /pricing on 'nfl-site-pricing'.
  const siteCopy = sitePageCopy(effectivePath);
  if (siteCopy && !sitePageEnabled(siteCopy.league, siteCopy.page, context.locals)) {
    previewRewrite = '/404';
  }
  const isPricing = (siteCopy?.page ?? effectivePath) === '/pricing';
  // The head-coach boards are a 'preview' feature of their own, for both
  // leagues -- the same namespace gate, so a public /coaches or
  // /year/N/coaches/<board> (and the /nfl twins) is the site's 404.
  if (isCoachBoardPath(effectivePath) && !isFeatureEnabled('coaches', context.locals)) {
    previewRewrite = '/404';
  }
  // Individual player pages are their own 'preview' namespace, for both
  // leagues: /players/<espn id> and /nfl/players/<espn id>. Same gate again --
  // the hrefs that reach them are gated in their own components, because a
  // public link into a 404 namespace is worse than no link at all.
  if (isPlayerPath(effectivePath) && !isFeatureEnabled('player-pages', context.locals)) {
    previewRewrite = '/404';
  }
  // The all-time player boards (/all-time/players/<category> and the /nfl twin): same gate.
  if (isAllTimePath(effectivePath) && !isFeatureEnabled('all-time-leaderboards', context.locals)) {
    previewRewrite = '/404';
  }
  // The stat-threshold search (/search/seasons and the /nfl twin): same gate.
  if (isStatSearchPath(effectivePath) && !isFeatureEnabled('stat-search', context.locals)) {
    previewRewrite = '/404';
  }
  // The champions pages (/history/champions and the /nfl twin, S13): same gate.
  if (isChampionsPath(effectivePath) && !isFeatureEnabled(CHAMPIONS_FLAG, context.locals)) {
    previewRewrite = '/404';
  }
  // The Form page (/year/<y>/form, /form and the /nfl twins, S1): same gate.
  if (isFormPath(effectivePath) && !isFeatureEnabled(FORM_FLAG, context.locals)) {
    previewRewrite = '/404';
  }
  // The league small multiples (/charts/league and the /nfl twin, S11): same gate.
  if (isMultiplesPath(effectivePath) && !isFeatureEnabled(MULTIPLES_FLAG, context.locals)) {
    previewRewrite = '/404';
  }
  // GoP Power Rankings (/nfl/rankings, S10): same gate. College's /rankings is public; its flagged views read the flag in the page.
  if (/^\/nfl\/rankings\/?$/.test(effectivePath) && !isFeatureEnabled(RANKINGS_FLAG, context.locals)) {
    previewRewrite = '/404';
  }
  // Basketball Season Search (/<league>/search/seasons, ACC-2026-0360): its own flag, inside the league's.
  if (bballSeasonSearchLeague(effectivePath) && !isFeatureEnabled(BBALL_SEASON_SEARCH_FLAG, context.locals)) {
    previewRewrite = '/404';
  }
  // The basketball all-time boards (/<league>/all-time/players/<category>, ACC-2026-0360): the same, under 'bball-all-time'.
  if (bballAllTimeLeague(effectivePath) && !isFeatureEnabled(BBALL_ALL_TIME_FLAG, context.locals)) {
    previewRewrite = '/404';
  }
  // The model prediction tracker (/predictions and each league's /<league>/predictions): same gate, and the league's
  // pregame flag too (PREGAME_FLAG): the page lists every game's projection, so it is never shown where the game pages hide it.
  const trackerLeague = predictionTrackerLeague(effectivePath);
  const trackerPregame = trackerLeague ? PREGAME_FLAG[trackerLeague] : null;
  if (trackerLeague && (!isFeatureEnabled('prediction-tracker', context.locals) || (trackerPregame && !isFeatureEnabled(trackerPregame, context.locals)))) {
    previewRewrite = '/404';
  }
  // The conference ladder (/conferences, college football): same gate.
  if (isConferenceLadderPath(effectivePath) && !isFeatureEnabled('cfb-conference-ladder', context.locals)) {
    previewRewrite = '/404';
  }
  // The conference hub (/conference/<slug>): same gate.
  if (isConferenceHubPath(effectivePath) && !isFeatureEnabled('cfb-conference-hub', context.locals)) {
    previewRewrite = '/404';
  }
  // The NBA team cap sheet (/nba/team/<id>/cap, ACC-0375): same gate, inside the league's.
  const capSheet = isNbaTeamCapPath(effectivePath);
  if (capSheet && !isFeatureEnabled('nba-team-cap-sheet', context.locals)) {
    previewRewrite = '/404';
  }
  // Game on Paper Pro: /pro/** and /pricing are one more 'preview' namespace. Past
  // the flag, a /pro path other than login/auth/logout/methodology needs a live
  // entitlement: the signed gop_pro cookie names an address, KV says what it bought
  // (resolved once here onto locals.pro, and only on /pro paths, so no public page
  // pays a KV read). No entitlement: pages go to /pricing, files get a bare 403 --
  // never a redirect that could hint at the object behind it.
  const proPath = isProPath(effectivePath);
  // 'gop-plus' shares Pro's sign-in and /pricing, so it opens those (and only those) even while 'pro' is off.
  // Flag off: plusShared is false and the gate is exactly the 'pro' one.
  const plusOn = isFeatureEnabled('gop-plus', context.locals);
  const plusShared = plusOn && (isPricing || isSharedSignInPath(effectivePath));
  if ((proPath || isPricing) && !isFeatureEnabled('pro', context.locals) && !plusShared) {
    previewRewrite = '/404';
  } else if (isProMbbPath(effectivePath) && !isFeatureEnabled('pro-mbb', context.locals)) {
    // men's college basketball inside Pro (pages and files): its own flag, asked before the entitlement
    previewRewrite = '/404';
  } else if (proPath) {
    const email = await proSessionEmail(context.request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET'));
    const ent = email ? await readEntitlement(email) : null;
    context.locals.pro = ent && email ? { ...ent, email } : null;
    // No entitlement, or one whose tier/add-ons don't cover this path (utils/pro.ts proRequirement).
    const allowed = context.locals.pro && proAllows(context.locals.pro, effectivePath);
    if (!allowed && !isOpenProPath(effectivePath)) {
      const headers = { 'Cache-Control': 'no-store' };
      if (effectivePath.startsWith('/pro/file/') || effectivePath === '/pro/board' || effectivePath === '/pro/export') {
        return new Response('Forbidden', { status: 403, headers });
      }
      return new Response(null, { status: 302, headers: { ...headers, Location: keepPreviewSurface('/pricing', url.pathname) } });
    }
  }
  // Game on Paper Plus: /plus/** is its own 'preview' namespace. Past the flag, every /plus path needs a live
  // entitlement of any tier (Pro includes Plus), read from the same signed gop_pro cookie and KV row, and only on
  // /plus paths. None: the API answers 401, a page or a download goes to the Plus card on /pricing.
  // Plus also opens a few public pages (isPlusGatedPage), and gates them only while 'gop-plus' is on for this viewer:
  // off, they stay free and cacheable, byte-for-byte today's. A page its own flag already 404s is left to that 404.
  let plusTeaserNext: string | null = null;
  const plusGatedPage = plusOn && previewRewrite !== '/404' && isPlusGatedPage(effectivePath, context.locals, url.searchParams);
  if (isPlusPath(effectivePath) || plusGatedPage) {
    if (!plusOn) {
      previewRewrite = '/404';
    } else {
      // A KV failure reads as no entitlement (the Plus card, no-store), never a 500 on a page that was free before 'gop-plus'.
      context.locals.plus = await readPlusViewer(context.request.headers.get('cookie'));
      // an admin passes a Plus-gated public page (not /plus/**, whose pages and API act on a subscriber's own account)
      if (!context.locals.plus && !(plusGatedPage && context.locals.adminPlus === true)) {
        const headers = { 'Cache-Control': 'no-store' };
        if (isPlusApiPath(effectivePath)) {
          return Response.json({ ok: false, error: 'plus required' }, { status: 401, headers });
        }
        // the page they came for, so the sign-in that follows lands back on it (utils/plus.ts PLUS_NEXT_COOKIE)
        const next = plusNextValue(`${url.pathname}${url.search}`);
        // 'plus-teasers': a board people search for renders its teaser (first rows + the Plus card) at its own URL, a 200
        // a crawler can rank, instead of the redirect; still no-store (withPreviewCacheGuard), and it remembers the page too
        // the Usage board teases its default view only: another season or sort goes there (utils/plus.ts usageTeaserDefault)
        const teaser = plusTeaserPage(effectivePath, context.locals, url.searchParams);
        const teaserHome = teaser ? usageTeaserDefault(effectivePath, url.searchParams) : null;
        if (teaser && !teaserHome) {
          context.locals.plusTeaser = true;
          plusTeaserNext = next;
        } else {
          // an admin's ?admin_view= / ?flags= ride along; anyone else's are dropped (they are inert for them anyway)
          // the reader's league keeps its own copy of /pricing where it is open (ACC-2026-0390, utils/sitePages.ts sitePageEnabled)
          const boardLeague = PREFIXED_LEAGUES.find((lg) => effectivePath.startsWith(LEAGUES[lg].urlPrefix + '/'));
          const card = sitePagePath(boardLeague, '/pricing#plus', context.locals);
          // an admin's overrides ride along to a league's copy they opened (?flags=nfl-site-pricing:on), as to the teaser's
          // home; the site's /pricing#plus is unchanged
          const target = teaserHome ?? (card === '/pricing#plus' ? null : card);
          const to = target ? (context.locals.adminAuthed === true ? carryAdminParams(target, url.search) : target) : card;
          const res = new Response(null, { status: 302, headers: { ...headers, Location: keepPreviewSurface(to, url.pathname) } });
          // to the default view: its teaser remembers itself (withPlusTeaserNext), which would overwrite this anyway
          if (next && !teaserHome) res.headers.append('Set-Cookie', sessionCookie(PLUS_NEXT_COOKIE, next, PLUS_NEXT_TTL_S, url));
          return res;
        }
      }
    }
  } else if (isPlusLaunched(context.locals) && (isBasketballPath(effectivePath)
    || (isFootballPlayerPath(effectivePath) && isFlagLive('player-pass-direction', context.locals)))) {
    // The basketball depth layer is a section gate on free pages (utils/features.ts BBALL_PLUS_FLAGS), and so is the football
    // player page's Passing Direction panel (utils/plus.ts passDirectionLocked): a signed-in visitor's entitlement is read so
    // the sections render for Plus; anyone else gets the free page, never a redirect.
    // No cookie, no KV read. A KV failure reads as no entitlement: the free page, as before 'gop-plus'.
    context.locals.plus = await readPlusViewer(context.request.headers.get('cookie'));
  } else if (capSheet && previewRewrite !== '/404') {
    // The cap sheet is Plus whether or not Plus has launched (owner D5): its route renders the sheet for Plus (or an
    // admin) and the Plus card otherwise. Every render of it is no-store (routes/nba/teamCap.ts).
    context.locals.plus = await readPlusViewer(context.request.headers.get('cookie'));
  }
  // The basketball market panels and the NFL props panel are Pro's (utils/features.ts BBALL_PRO_FLAGS, NFL_PRO_FLAGS):
  // on a game page where one of its league's flags is live for this viewer (utils/pro.ts hasProPanels), the odds board's
  // entitlement is read onto locals.pro, so the panels and their reads run for Pro (and a signed-in admin, features.ts
  // isFeatureEnabled) only; anyone else gets the page without them, never a redirect. No cookie, no KV read. A KV failure
  // reads as no entitlement: the page without the panels. A Pro or admin render is never cached (withPreviewCacheGuard;
  // an admin's request skips Workers Caching too, cacheKey.ts skipsCache).
  const proPanels = previewRewrite !== '/404' && hasProPanels(effectivePath, (f) => isFlagLive(f, context.locals));
  if (proPanels) {
    context.locals.pro = await proOddsViewer(context.request.headers.get('cookie'), getSecret('PRO_COOKIE_SECRET')).catch((err) => { captureException(err); return null; });
  }

  // The visitor rides on the collector whether or not this Worker ships telemetry: the API
  // logs its own request rows, and callerHeaders() attributes them from here. Made before the
  // admin gate, so a sign-in outcome it audits ships even when the gate answers early.
  const collector = createCollector();
  collector.game_id = (url.pathname.match(GAME_ID_RE) || [])[1] ?? null;
  collector.client = {
    ip: clientIp(context.request.headers, safeClientAddress(context)),
    ua: context.request.headers.get('user-agent') ?? '',
    page: url.pathname,
  };
  // A Plus, admin or Pro-panel render is never cached (withPreviewCacheGuard), so its Data API reads go through the per-isolate
  // data copy (resources/sdv.ts): the rows, never the page. Every other render reads SDV_API_CACHE as before.
  if (hasPlusView(context.locals) || (proPanels && context.locals.pro)) collector.payloadMemo = true;

  const key = getSecret('GOP_INGEST_KEY') ?? '';
  const enabled = (getSecret('TELEMETRY_ENABLED') ?? '1') !== '0' && !!key;
  const t0 = Date.now();

  if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) {
    // Two ways in: the signed session cookie a browser gets from /admin/login,
    // or basic auth for scripted callers (the purge workflow curls with -u,
    // which sends its Authorization header proactively -- no 401 challenge
    // needed, so the browser popup is gone for good).
    // Sign-out is open too: it must clear the cookie even when the session can't be verified (KV
    // down), and logout.ts refuses a cross-site post itself.
    const open = url.pathname === '/admin/login' || url.pathname === '/admin/api/login' || url.pathname === '/admin/api/logout';
    const adminCookieOk = context.locals.adminAuthed === true;  // verified above, on every path
    const authz = context.request.headers.get('authorization');
    // An answer the gate gives itself still ships its audit rows and request row.
    const early = (res: Response) => { if (enabled) emit(context, collector, url, res, res.status, t0, key); return res; };
    // Basic-auth outcomes land in the Audit tab as admin-login rows, like the form's. The actor is
    // the vetted service identity on success, else a placeholder: the header's username is unverified.
    const auditBasic = (actor: string, detail: string, ok: boolean) =>
      gopStorage.run(collector, () => auditAdmin({ adminActor: actor }, 'admin-login', detail, ok));
    let basicOk = false;
    // Only without a session: a signed-in browser that also caches basic credentials must not
    // spend the limiter, be refused by it, or write a service-account row per request.
    if (!adminCookieOk && authz?.startsWith('Basic ')) {
      // basic auth is the same ADMIN_PASS the form once took, so it shares the form's per-IP
      // failure buckets: a guesser can't sidestep the sign-in page by sending headers instead. Its
      // own per-minute limiter (ADMIN_BASIC_RATE) caps a parallel burst the buckets can't see, and
      // keeps the service account's requests off the form's budget.
      const ip = loginIp(context.request.headers);
      const buckets = await failBuckets(ip);
      const lock = await loginLocked(ip, buckets, { limiter: 'ADMIN_BASIC_RATE' });
      if (lock) {
        if (await firstThrottleInWindow(ip, 'basic', 'unknown')) auditBasic('(unknown user)', 'basic auth: throttled', false);
        // the burst limiter clears within its 60 s period (wrangler.jsonc); a failure window in 15 min
        return early(Response.json({ ok: false, error: 'too many attempts' },
          { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': lock === 'burst' ? '60' : '900' } }));
      }
      basicOk = checkBasicAuth(authz, getSecret('ADMIN_USER'), getSecret('ADMIN_PASS'));
      if (basicOk) {
        auditBasic(serviceUser().user, 'basic auth (service account)', true);
      } else {
        await recordLoginFailure(buckets);
        auditBasic('(unknown user)', 'basic auth: bad credentials', false);
      }
    }
    // A UI account that still has to choose its own password (utils/adminAccounts.ts): the password page, its API
    // and sign-out (already open) are its whole admin. Every other /admin page sends it to the password page and
    // every other API refuses it; it was never adminAuthed, so no admin tool renders for it anywhere else either.
    const pending = !adminCookieOk && !basicOk ? context.locals.adminPending : undefined;
    if (pending && !open) {
      if (url.pathname === '/admin/password' || url.pathname === '/admin/api/password') {
        context.locals.adminActor = pending.user;
      } else if (url.pathname.startsWith('/admin/api/')) {
        return early(Response.json({ ok: false, error: 'choose your password first' },
          { status: 403, headers: { 'Cache-Control': 'no-store' } }));
      } else {
        return early(context.redirect('/admin/password', 302));
      }
    }
    if (!open && !pending && !adminCookieOk && !basicOk) {
      if (url.pathname.startsWith('/admin/api/')) {
        return early(Response.json({ ok: false, error: 'auth required' },
          { status: 401, headers: { 'Cache-Control': 'no-store' } }));
      }
      return early(context.redirect('/admin/login', 302));
    }
    if (adminCookieOk || basicOk) {
      context.locals.adminAuthed = true;
      // vetted here, where auth is actually verified: a named account's session,
      // else the service account (basic auth: the purge workflow and other scripts),
      // else a shared-login v1 cookie from before accounts existed
      if (!context.locals.adminUser && basicOk) context.locals.adminUser = serviceUser();
      context.locals.adminActor = context.locals.adminUser?.user ?? 'admin-cookie';
    }
  }

  // Only the fixed admin URL accepts a comparison request. Authenticate it above,
  // then render an isolated GET, never the operator’s own session or query string.
  if (url.pathname === '/admin/access' && url.searchParams.has('frame')) {
    const { renderSample } = await import('./admin/accessFrame');
    return gopStorage.run(collector, () => renderSample(context, next));
  }

  // the two browser report sinks log themselves: a request_log row per report would double the ingest
  if (!enabled || url.pathname.startsWith('/api/client-log') || url.pathname.startsWith('/api/csp-report')) {
    let plain: Response;
    try {
      plain = await gopStorage.run(collector, () => next(previewRewrite as any));
    } catch (err) {
      captureException(err); // Sentry (utils/sentry.ts); a no-op until SENTRY_DSN is set
      throw err;
    }
    return withPlusTeaserNext(withFontPreload(withPageCacheTag(context, withPreviewCacheGuard(context, markOfflineFinal(context, plain, isPerViewerRender(context, url))))), plusTeaserNext, url);
  }

  let response: Response;
  try {
    response = await gopStorage.run(collector, () => next(previewRewrite as any));
  } catch (err) {
    captureException(err); // Sentry (utils/sentry.ts); a no-op until SENTRY_DSN is set
    collector.render_outcome = 'failed';
    // a signed-in customer's failure carries their key (never the address), for /admin's Customers tab
    const signedIn = context.locals.pro?.email ?? context.locals.plus?.email;
    const who = signedIn ? await customerKey(signedIn).catch(() => null) : null;
    collector.events.push({ table: 'error_log', row: {
      service: 'astro', level: 'error',
      message: String((err as Error)?.message ?? err).slice(0, 500),
      stack: String((err as Error)?.stack ?? '').slice(0, 4000),
      path: url.pathname.slice(0, 300), game_id: collector.game_id, context: who ? JSON.stringify({ who }) : null } });
    emit(context, collector, url, null, 500, t0, key);
    throw err;
  }
  // 'Flag Preview Opened': a page of the /preview surface rendered for a cookie holder
  if (previewRewrite && response.status === 200 && (response.headers.get('content-type') ?? '').startsWith('text/html')) {
    // locals.plus is read on Plus paths only; elsewhere the plan is read here for the count (no session, no KV read)
    const viewer = context.locals.plus ?? await readPlusViewer(context.request.headers.get('cookie'));
    gopStorage.run(collector, () => featureEvent('Flag Preview Opened', viewer?.tier, url.pathname, context.request.headers));
  }
  emit(context, collector, url, response, response.status, t0, key);
  return withPlusTeaserNext(withFontPreload(withPageCacheTag(context, withPreviewCacheGuard(context, markOfflineFinal(context, response, isPerViewerRender(context, url))))), plusTeaserNext, url);
}) satisfies MiddlewareHandler;

/** A teaser render (middleware's Plus gate, 'plus-teasers') remembers its page like the redirect it replaces. */
function withPlusTeaserNext(response: Response, next: string | null, url: URL): Response {
  if (next) response.headers.append('Set-Cookie', sessionCookie(PLUS_NEXT_COOKIE, next, PLUS_NEXT_TTL_S, url));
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
export function withPageCacheTag(context: any, response: Response): Response {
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

function emit(context: any, c: GopCollector, url: URL, res: Response | null, status: number, t0: number, key: string) {
  try {
    // skip static asset noise; page/API/upstream signal only
    if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/_astro/')) return;
    const h = context.request.headers;
    c.events.push({ table: 'request_log', row: {
      service: 'astro',
      method: context.request.method,
      path: url.pathname.slice(0, 300),
      route_pattern: (context.routePattern as string | undefined) ?? url.pathname.slice(0, 300),
      status,
      duration_ms: Date.now() - t0,
      ip: clientIp(h, safeClientAddress(context)),
      ua: (h.get('user-agent') ?? '').slice(0, 400),
      referrer: (h.get('referer') ?? '').slice(0, 400) || null,
      game_id: c.game_id,
      // content-length is absent on streamed SSR responses; null then, by design
      bytes_out: parseIntOrNull(res?.headers.get('content-length')),
      // what the app *asked* the CDN to do. An edge HIT never reaches the
      // Worker at all, so a true hit/miss verdict is not observable here --
      // this records caching intent, which is the actionable half.
      cache_status: c.cache_status ?? res?.headers.get('cache-control')?.slice(0, 80) ?? null,
      render_outcome: c.render_outcome,
      missing_datasets: c.missing_datasets,
    } });
    const pythonBase = getSecret('PYTHON_HTTP_URL') || 'http://python:5000';
    const p = sendToIngest(c.events, { url: `${pythonBase}/gop/ingest`, key, origin: getSecret('GOP_ORIGIN_KEY') });
    // Workers: keep the isolate alive for the POST; node dev: fire-and-forget.
    // NOTE: locals.runtime.ctx THROWS in @astrojs/cloudflare v14 (removed API);
    // the execution context now lives at locals.cfContext.
    (context.locals as any)?.cfContext?.waitUntil?.(p);
  } catch {
    /* fail-open */
  }
}

function parseIntOrNull(v: string | null | undefined): number | null {
  const n = Number(v);
  return v != null && Number.isFinite(n) ? n : null;
}

function safeClientAddress(context: any): string | null {
  try { return context.clientAddress ?? null; } catch { return null; }
}

// isPlusGatedPage lives in utils/plus.ts (worker.ts's cache-key layer reads it too); re-exported for the tests.
export { isPlusGatedPage };

// A previewing admin's render must never enter Workers Caching. set(false)
// alone emits no header (heuristic 2h cache -- see 311d80e); no-store is the
// explicit opt-out, and cache.set(false) after render wins over any options
// the page itself accumulated.

/**
 * A render for one viewer, or of a path that is always per viewer: never shared from Workers Caching, never kept by the
 * 'pwa' service worker (utils/pwa.ts markOfflineFinal). The preview state is withPreviewCacheGuard's own test, not this.
 */
export function isPerViewerRender(context: any, url: URL): boolean {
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
      || /^\/(account(\/|$)|billing\/)/.test(url.pathname);
}

export function withPreviewCacheGuard(context: any, response: Response): Response {
  const url = new URL(context.request.url);
  // Scoped to the preview state: once the flag is 'on' the span means the same
  // thing to everyone and these URLs become cacheable again.
  // Preview renders are per-viewer; /admin responses are authenticated. Either
  // way a cached copy would be served to the wrong audience on a HIT -- and a
  // HIT never runs the Worker, so the auth check would be skipped entirely.
  const isPreviewPath = url.pathname === PREVIEW_PATH_PREFIX || url.pathname.startsWith(PREVIEW_PATH_PREFIX + '/');
  if (context.locals?.preview === true || isPreviewPath || isPerViewerRender(context, url)) {
    try { context.cache?.set(false); } catch { /* cache provider absent in dev */ }
    response.headers.set('Cache-Control', 'no-store');
    if (isPreviewPath) response.headers.set('X-Robots-Tag', 'noindex');
  }
  return response;
}
