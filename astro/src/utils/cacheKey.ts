/**
 * The Workers cache keys every response on its path and query string, so any query parameter, even one no
 * page reads (`?x=1`, a `utm_*`, the stat card's day bucket `v`), was a fresh miss and a full render (#480).
 * worker.ts hands every page request to the cached `Site` entrypoint through `keyedRequest`, which keeps only
 * the parameters below, in name order. The page then renders from the URL it is keyed on, so a parameter
 * missing here stops working (a page renders its default) but can never be served under another URL's key.
 *
 * Global, not per route: one name list is far smaller than a table of ~60 routes, and a name kept for a route
 * that ignores it only costs that route the miss it already had. test/cacheKey.test.ts scans src/ for every
 * literal searchParams read and fails when one is missing here.
 */
import { ADMIN_COOKIE } from './adminSession';
import { FLAGS_PARAM, SOURCE_PARAM, VIEW_PARAM } from './adminView';
import { FLAGS } from './features';
import { FINDER_STATS, FOOTBALL_PLAYER_STATS, FOOTBALL_TEAM_STATS } from '../features/gameFinder/filters';
import { CONDITION_PARAMS } from '../features/seasonFinder/filters';
import { isBasketballPath, isPlusGatedPage, isPlusPlayerPath, isTeamLeadersPath } from './plus';
import { PREVIEW_PATH_PREFIX, VIEW_PARAMS, readCookie } from './preview';
import { hasProPanels } from './pro';
import { parseSpan } from './span';
import { STAT_FILTERS } from './statSearch';
import { BBALL_STAT_FILTERS } from './bballSeasonSearch';

// Only the uncached owner view reads these. Never split a public cache key on them.
const ACCESS_PARAMS = ['surface', 'addon', 'frame'];
export const CACHE_KEY_PARAMS: ReadonlySet<string> = new Set([
    // the Checkout outcome note on /pricing (pages/billing/checkout.ts)
    'billing',
    // the Checkout session /billing/success reads (pages/billing/success.astro)
    'session_id',
    // the invoice-list cursor on /account (pages/account.astro)
    'inv_after',
    // which part's plan /billing/portal opens the plan-change page for (pages/billing/portal.ts)
    'change',
    // seasons and pickers, read across the football and basketball routes
    'season', 'site', 'team', 'player', 'conference', 'group', 'date', 'view', 'poll',
    // sortable tables and leaderboards (utils/leaderboards.ts parseControls, routes/basketball/*)
    'sort', 'dir', 'mode', 'board', 'basis', 'unit', 'impact', 'qualified', 'min', 'lsort', 'ldir', 'lplayer',
    // the NBA trade builder's moved players (routes/basketball/tradeBuilder.ts; `team` and `with` are above and below)
    'send', 'get',
    // the CFB season leaderboards' Power / Group filter (utils/conferenceFilter.ts; `conference` is above)
    'tier',
    // the conference hub's second conference (utils/conferenceHub.ts; `season` is above)
    'vs',
    // the college player boards' class filter (utils/classFilter.ts)
    'class',
    // the college team scatter's conference or D-I medians (routes/basketball/scatter.ts, ACC-2026-0374)
    'medians',
    // the availability reports' latest status (routes/availability.ts; `week`, `conference` and `team` are here too)
    'status',
    // the CFB player boards' week mode (TFD-1, resources/weeklyLeaders.ts)
    'week',
    // the coach Situations board's opt-out of its early-season fallback to the last season (routes/leaderboards.ts)
    'season_view',
    // the Form page's metric (the league charts' too, routes/league.ts), window and who is shown (utils/form.ts; `unit` and `view` are above)
    'metric', 'window', 'active',
    // the teams the rankings' Movement chart draws (routes/rankings.ts; `view`, `poll`, `season` and `week` are above)
    'show',
    // basketball team and player splits
    'situation', 'games', 'onoff', 'wowy', 'side', 'tiers', 'trend',
    // the football team-season page's Passing Direction side select (components/team/PassDirectionTable.astro)
    'pass_side',
    // lineup shot chart (routes/basketball/lineupShots.ts)
    'p', 's', 'op', 'os',
    // shot chart filters (basketball/shotFilters.ts), shift chart, plays order, garbage time
    'shot_team', 'shot_player', 'shot_period', 'shot_result', 'shot_zone', 'shot_type', 'shot_move', 'shot_assist',
    'shot_on', 'shot_off', 'shift_on', 'order', 'garbage',
    // the shot charts' shared view, bins, comparison and filters (nba/shotViews.ts)
    'shot_view', 'shot_size', 'shot_vs', 'shot_opp', 'shot_garbage',
    // the lineup finder (routes/basketball/lineupFinder.ts; its filters inside a game in utils/lineupFinderLog.ts, `garbage` above) and the player table (utils/playerTable.ts); team, season, venue, games, show, min, sort and dir are above or below
    'players', 'opponent', 'result', 'period', 'left', 'score', 'luck', 'with', 'seasons', 'stats', 'role', 'age', 'height', 'pool', 'format',
    // the team range board (routes/basketball/teamGames.ts; `sort` and `season` are above) and one coach's jobs (routes/basketball/coachStaff.ts)
    'stat', 'trim', 'coach',
    // the player comparison's career chart (routes/basketball/compare.ts; `by` is below)
    'career', 'near',
    // best games, compare, the matchup builder, the chart builder
    'from', 'to', 'ids', 'venue', 'awaySeason', 'awayTeamId', 'homeSeason', 'homeTeamId', 'x', 'y', 'hl',
    // the chart builder's player mode (routes/charts.ts; 'min' and 'mode' are above)
    'entity', 'category', 'pos',
    // the wins /win-totals asks about (routes/seasonTools.ts; `week`, `season` and `conference` are above)
    'wins',
    // the position rooms' room and the player lists' page (utils/positionRooms.ts, utils/playerLists.ts)
    'room', 'page',
    // game pages and share cards
    'spoilers', 'state', 'variant',
    // the draft pages' draft, round and school (utils/draftPipeline.ts; `group` and `state` are above)
    'draft', 'round', 'school',
    // the best stretches page's decade (routes/basketball/savedBoards.ts; `seasons` is above)
    'decade',
    // the honor the honors page shows (utils/honors.ts; `season` and `school` are above)
    'award',
    // the football game page's quarter, half or clock range (utils/gameSpan.ts), keyed on what it parses to (keyedRequest)
    'span',
    // spans.json's binding to the page that links it: its generation, source and digest (routes/gameSpans.ts spansBinding)
    'gen', 'src', 'h',
    // /api/search
    'q', 'league', 'type',
    // admin view, flag override and source switch (utils/adminView.ts), preview links (utils/preview.ts)
    'admin_view', 'flags', 'source', 'preview_key', ...ACCESS_PARAMS,
    // the stat search form (utils/statSearch.ts)
    ...Object.keys(STAT_FILTERS),
    // basketball's (utils/bballSeasonSearch.ts)
    ...Object.keys(BBALL_STAT_FILTERS),
    // the game finder (features/gameFinder/filters.ts): every sport's thresholds, read in a loop the scan cannot see, and site / result, and the
    // opponent (its team is `team`, above)
    ...Object.keys(FINDER_STATS), ...Object.keys(FOOTBALL_PLAYER_STATS), ...Object.keys(FOOTBALL_TEAM_STATS), 'ha', 'res', 'opp',
    // the season finders' stat rows (features/seasonFinder/filters.ts); seasons, team, position, conference and sort are above
    ...CONDITION_PARAMS,
    // their question box, and the every-season search only its table's links ask for (features/seasonFinder/route.ts);
    // the last three are a signed AI reading's (features/seasonFinder/readLink.ts)
    'ask', 'all', 'by', 'unused', 'sig',
]);

/** Read only for an authenticated admin (middleware.ts applyAdminView, routes/game.ts and routes/basketball/game.ts
 *  `?source=`), so a request without the admin cookie is keyed without them. */
const ADMIN_ONLY_PARAMS: ReadonlySet<string> = new Set([VIEW_PARAM, FLAGS_PARAM, SOURCE_PARAM, ...ACCESS_PARAMS]);

/** Read only by spans.json (routes/gameSpans.ts), so any other path is keyed without them: `/game/<id>?gen=1` is the page. */
const SPANS_ONLY_PARAMS: ReadonlySet<string> = new Set(['gen', 'src', 'h']);

/** Left exactly as requested: Astro's own endpoints (server islands, actions, images) and the private,
 *  uncached /admin, /pro and /plus trees, which read or forward query strings wholesale, also as the admin
 *  preview surface's /preview/admin, /preview/pro and /preview/plus (middleware.ts rewrites those onto the trees);
 *  and /account and /billing, per subscriber and never cached either (middleware.ts). */
const UNKEYED = /^\/(_|(preview\/)?(admin|pro|plus)(\/|$)|(account|billing)(\/|$))/;

/** The request the cached entrypoint sees: unread query parameters dropped, the rest in name order. */
export function keyedRequest(request: Request): Request {
    if (request.method !== 'GET' && request.method !== 'HEAD') return request;
    const url = new URL(request.url);
    if (!url.search || UNKEYED.test(url.pathname)) return request;
    // the admin-only overrides count only for a request holding the admin cookie (which skipsCache renders uncached);
    // for everyone else the middleware never reads them, so a shared ?admin_view= link is keyed as the clean URL
    const admin = !!readCookie(request.headers.get('cookie'), ADMIN_COOKIE);
    // sort is stable, so a repeated name (`?p=1&p=2`) keeps its order
    // spans.json reads its binding and nothing else, so another kept name (`spoilers`, `state`) would be another full read
    const spans = url.pathname.endsWith('/spans.json');
    // the preview switcher's (utils/viewAs.ts), which only that never-cached surface reads
    const surface = url.pathname === PREVIEW_PATH_PREFIX || url.pathname.startsWith(PREVIEW_PATH_PREFIX + '/');
    const keep = (k: string) => (surface && VIEW_PARAMS.has(k)) || (admin || !ADMIN_ONLY_PARAMS.has(k))
        && (spans ? SPANS_ONLY_PARAMS.has(k) || ADMIN_ONLY_PARAMS.has(k) : CACHE_KEY_PARAMS.has(k) && !SPANS_ONLY_PARAMS.has(k));
    // an unreadable span is the full game, and a clock range is rounded to 30 seconds: one key for each page it renders
    const span = parseSpan(url.searchParams.get('span'))?.key;
    if (span) url.searchParams.set('span', span);
    else url.searchParams.delete('span');
    const kept = [...url.searchParams].filter(([k]) => keep(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    url.search = new URLSearchParams(kept).toString();
    return new Request(url, request);
}

/**
 * A page request from a browser holding the admin session cookie skips Workers Caching (worker.ts renders it in the
 * uncached default entrypoint). A cache HIT never runs the middleware, so it served a signed-in admin the public copy:
 * no Feedback button, no admin tools (ACC-2026-0147, /nfl/year/2026/type/3/week/4). The middleware still verifies the
 * cookie, and its render is still marked uncacheable (withPreviewCacheGuard); a forged cookie gets the public page,
 * rendered rather than cached, which any kept query value already allows. The request is keyed like everyone else's, so
 * an admin sees what the public copy would (a page reading an unkept parameter shows its default to both). The UNKEYED
 * trees stay in Site: /admin's purge endpoints must run there (a purge reaches only its caller's entrypoint), and the
 * others have no admin-only content. A preview cookie alone (a magic link, no admin login) still gets the cached copy on
 * a clean URL; that viewer's surface is /preview/<path>, which is never cached.
 */
export function skipsCache(request: Request): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    const url = new URL(request.url);
    if (UNKEYED.test(url.pathname)) return false;
    if (plusGatedForEveryone(url)) return true;
    return !!readCookie(request.headers.get('cookie'), ADMIN_COOKIE);
}

/**
 * Once 'gop-plus' is on, a basketball page renders the depth sections (features.ts BBALL_PLUS_FLAGS) for a Plus viewer
 * only, so only a Plus viewer's request skips Workers Caching. Anyone else signed in (a lapsed or unpaid account) gets the
 * cached free page anonymous visitors get, which is the same page: nothing else on a basketball page reads the cookie.
 * The football player page joins once 'player-pass-direction' (or its league's 'cfb-player-war' / 'nfl-player-war') is 'on': its Passing Direction
 * panel and Value block are Plus sections (utils/plus.ts isPlusPlayerPath, playerSectionLocked), so a Plus viewer's player page skips the cache the same way.
 * `isPlus` is the entitlement check (worker.ts: resources/pro.ts plusViewer, never rejecting), asked only for a GET or
 * HEAD with cookies on a basketball path; it reads KV only for a valid gop_pro cookie (proSession verifies it first).
 * No leak either way: Site caches only renders the middleware made without Plus (withPreviewCacheGuard marks a Plus
 * render no-store), and a Plus viewer sent to Site by a stale answer gets the free page, never another viewer's.
 */
export async function rendersForPlus(request: Request, isPlus: (cookieHeader: string) => Promise<boolean>): Promise<boolean> {
    if (FLAGS['gop-plus'] !== 'on' || (request.method !== 'GET' && request.method !== 'HEAD')) return false;
    const cookie = request.headers.get('cookie');
    const path = new URL(request.url).pathname;
    // Football player panels and Team Leaders companion columns depend on the viewer once their flags are public.
    const live = (flag: string) => FLAGS[flag] === 'on';
    if (!cookie || !(isBasketballPath(path) || isPlusPlayerPath(path, live) || isTeamLeadersPath(path, live))) return false;
    return isPlus(cookie);
}

/**
 * Once 'bball-lines' or 'bball-props' is 'on', a basketball game page renders those market panels (features.ts
 * BBALL_PRO_FLAGS) for a Pro viewer only, and once 'nfl-props' is 'on' an NFL game page its props panel (NFL_PRO_FLAGS),
 * so a Pro viewer's request for such a page skips Workers Caching: a HIT would serve them the free copy. Everyone else, signed in or not, gets the cached free page, which never carries the panels: the
 * middleware renders them only with `locals.pro` or for a signed-in admin (whose request skipsCache sends past the cache
 * anyway), and withPreviewCacheGuard marks either render no-store. `isPro` is the
 * odds board's entitlement check (worker.ts: resources/pro.ts proOddsViewer, never rejecting), asked only for a GET or
 * HEAD with cookies on such a game page (utils/pro.ts hasProPanels). While the flags are 'preview' this is false: a
 * preview viewer's render is no-store anyway, and their surface is /preview/<path>, as for every preview feature.
 */
export async function rendersForPro(request: Request, isPro: (cookieHeader: string) => Promise<boolean>): Promise<boolean> {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    const cookie = request.headers.get('cookie');
    if (!cookie || !hasProPanels(new URL(request.url).pathname, (f) => FLAGS[f] === 'on')) return false;
    return isPro(cookie);
}

/**
 * A page Plus gates for every viewer ('gop-plus' on, and the page's own flags on: utils/plus.ts isPlusGatedPage) never
 * reaches Workers Caching. While 'gop-plus' was 'preview' these were free, public pages and cached for up to 3 days
 * (astro.config.mjs route rules: /year/** team boards, /charts/** builder). A HIT never runs the middleware, so the
 * copies cached before the flip would keep serving the page free, past the entitlement check, until they expired. Skipping
 * the cache here means the gate takes effect once the deploy reaches 100% (isolates on the old version keep serving until
 * then), with no purge to time; features.ts 'gop-plus' says when to purge for the entry points. The gated render is no-store anyway
 * (middleware.ts withPreviewCacheGuard), so nothing cacheable is lost; its Data API reads still come from SDV_API_CACHE.
 * Public flag states only (no locals here): a viewer previewing 'gop-plus' or a page flag uses /preview/<path>, as above.
 */
export function plusGatedForEveryone(url: URL): boolean {
    return FLAGS['gop-plus'] === 'on' && isPlusGatedPage(url.pathname, undefined, url.searchParams);
}
