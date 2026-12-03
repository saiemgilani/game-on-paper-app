import type { APIRoute } from 'astro';
import { collectInvalidationTags } from 'astro/cache/provider-utils';
import * as workers from 'cloudflare:workers';
import { env } from 'cloudflare:workers';
import { auditAdmin } from '../../../utils/telemetry';
import { settledKey } from '../../../resources/python';
import { BASKETBALL_LEAGUES, PREFIXED_LEAGUES, leaguePath, type League } from '../../../utils/league';
import { PAGE_CACHE_TAG } from '../../../utils/pageCacheTag';

/** every league with game pages: an id is purged under each, since the caller need not say which */
const GAME_LEAGUES: readonly League[] = ['cfb', ...PREFIXED_LEAGUES];

export const prerender = false;

// Purge cached pages from inside the Worker. Workers Caching is scoped to the
// Worker: no zone-level purge (dashboard, API, Terraform) reaches it, only
// ctx.cache.purge -- which Astro exposes as cache.invalidate. Behind /admin
// basic auth.
//   ?tags=game-completed          every final game page (after a parser fix)
//   ?ids=401856766,401864570      specific games (also resets their regression mark)
//   ?tags=league-flip             every cached page's Header, after a league flag or a Header flag goes
//                                 public (TAG_PRESETS below)
// Both may be combined. The API-layer response cache is keyed on PROCESSOR_VERSION,
// so a deploy that changes python/ or sportsdataverse-py main already invalidates it;
// this only has to clear the rendered pages, and an id's settled-final copy in R2.
// A tag cannot reach those copies: bump python/CACHE_GENERATION to re-key them all.
const KNOWN_TAGS = new Set(['game-completed', 'game-in-progress', 'game-scheduled-today',
    'game-scheduled-future', 'scoreboard', 'matchup', 'favorites-enabled',
    // week/schedule + chart pages (see the tags: lists in utils/config.ts and pages/)
    'week-complete', 'week-in-progress', 'week-scheduled-current-week',
    'week-scheduled-current-season', 'chart',
    // every individual player page (routes/player.ts), after a producer republish
    'player',
    // /year/* and /team/* (route rules in astro.config.mjs, 3-day maxAge) and the teams
    // index pages: without these a summaries republish waits out the TTL or a redeploy
    'season', 'team', 'teams-index',
    // the /trends, /charts/* and /teams, /players route rules (astro.config.mjs)
    'charts', 'leaderboards',
    // every share card (routes/shareCard.ts caches each under it)
    'share-card',
    // /playoff (pages/playoff.astro, 1 h + 1 h stale): after a Best x Most Deserving data refresh lands
    'playoff',
    // every basketball page of one league (routes/basketball/cache.ts, game.ts, scoreboard.ts tag each with its slug)
    ...BASKETBALL_LEAGUES,
    // /sitemap-index.xml and the player sitemaps, after a flag promotion changes what they list
    'sitemap',
    // /about (pages/about.astro, 1 day + 1 day stale), /rankings (1 h + 2 h stale), /data-sources (5 min)
    'about', 'rankings', 'data-sources',
    // every cached HTML page (middleware.ts withPageCacheTag), so one purge reaches every cached Header
    PAGE_CACHE_TAG]);

/**
 * Named sets of tags, expanded before the tags are checked. `league-flip`: after a league's flag (or any flag that
 * changes the Header) goes public, every cached page still shows the Header it was rendered with, and a final game
 * page keeps it for a year. PAGE_CACHE_TAG reaches every page cached from the deploy that added it on; the page tags
 * after it reach the copies cached before that, which carry no PAGE_CACHE_TAG; 'sitemap' lists the league's pages
 * once its flag is on. Not 'share-card': a card is an image, with no Header.
 */
export const TAG_PRESETS: Record<string, readonly string[]> = {
    'league-flip': [PAGE_CACHE_TAG,
        'game-completed', 'game-in-progress', 'game-scheduled-today', 'game-scheduled-future', 'scoreboard', 'matchup',
        'week-complete', 'week-in-progress', 'week-scheduled-current-week', 'week-scheduled-current-season', 'chart',
        'player', 'season', 'team', 'teams-index', 'charts', 'leaderboards', 'playoff', 'about', 'rankings', 'data-sources',
        ...BASKETBALL_LEAGUES, 'sitemap'],
};

/** Workers Caching's purge, when this runs on Workers (dev and tests have none). */
function workersPurge(): ((o: { tags: string[] }) => Promise<{ success?: boolean; errors?: unknown[] } | undefined>) | undefined {
    try {
        const c = (workers as any).cache;
        return typeof c?.purge === 'function' ? (o) => c.purge(o) : undefined;
    } catch {
        return undefined; // a module mock without a `cache` export
    }
}

/**
 * cache.invalidate, but a failed purge is an error. Workers Caching's purge resolves `{ success: false, errors }`
 * instead of rejecting (worker.ts checks it for the cron), and Astro's Cloudflare provider awaits it and drops the
 * result, so through cache.invalidate a failed purge reads as done. Same tags as the provider: the given tags, and
 * `astro-path:<path>` for a path. Outside Workers it is cache.invalidate.
 */
async function invalidate(context: Parameters<APIRoute>[0], options: { tags?: string[]; path?: string }): Promise<void> {
    const purge = workersPurge();
    if (!purge) return context.cache.invalidate(options);
    const tags = collectInvalidationTags(options);
    if (tags.length === 0) return;
    const res = await purge({ tags });
    if (res && res.success === false) throw new Error(`purge failed: ${JSON.stringify(res.errors ?? [])}`);
}

export const GET: APIRoute = async (context) => purge(context);
export const POST: APIRoute = async (context) => purge(context);

async function purge(context: Parameters<APIRoute>[0]): Promise<Response> {
    // A request another site started (a link or an image pointing here) never purges: the admin cookie is
    // SameSite=Lax, so a top-level GET from anywhere carries it, and one click would drop every cached page.
    // Browsers send Sec-Fetch-Site; the purge workflow's curl sends none and authenticates with basic auth.
    if (context.request.headers.get('sec-fetch-site') === 'cross-site') {
        return Response.json({ ok: false, error: 'cross-site request refused' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
    }
    const q = context.url.searchParams;
    let ids = (q.get('ids') ?? '').split(',');
    let tags = (q.get('tags') ?? '').split(',');
    if (context.request.method === 'POST') {
        try {
            const body = (await context.request.json()) as { ids?: unknown[]; tags?: unknown[] };
            ids = ids.concat(body?.ids?.map(String) ?? []);
            tags = tags.concat(body?.tags?.map(String) ?? []);
        } catch { /* no body */ }
    }
    ids = [...new Set(ids.map((s) => s.trim()).filter((s) => /^\d{6,12}$/.test(s)))];
    // own keys only: an inherited name (toString, __proto__) is an unknown tag, a 400, not a preset
    tags = tags.flatMap((s) => (Object.hasOwn(TAG_PRESETS, s.trim()) ? TAG_PRESETS[s.trim()] : [s]));
    const badTags = tags.map((s) => s.trim()).filter((s) => s && !KNOWN_TAGS.has(s));
    tags = [...new Set(tags.map((s) => s.trim()).filter((s) => KNOWN_TAGS.has(s)))];
    if (badTags.length) return Response.json({ ok: false, error: `unknown tags: ${badTags.join(',')}`, known: [...KNOWN_TAGS], presets: Object.keys(TAG_PRESETS) }, { status: 400 });
    if (ids.length === 0 && tags.length === 0) return Response.json({ ok: false, error: 'give ?ids= and/or ?tags=' }, { status: 400 });

    const results: Record<string, string> = {};
    if (tags.length) {
        try {
            await invalidate(context, { tags });
            for (const t of tags) results[`tag:${t}`] = 'purged';
        } catch (e: any) {
            for (const t of tags) results[`tag:${t}`] = `error: ${e?.message ?? e}`;
        }
    }
    for (const id of ids) {
        // An ESPN game id belongs to one league, but the caller need not say
        // which: purging the other leagues' paths and marks is a harmless miss.
        // Every step runs even when one fails, so one league's error leaves no other stale.
        const steps = GAME_LEAGUES.flatMap((lg) => {
            const page = leaguePath(lg, `/game/${id}`);
            return [
                () => invalidate(context, { path: page }),
                // and its share card, which caches for up to a year once final: a re-purge
                // after a source pin changes (utils/sourceOverride.ts) has to reach it too
                () => invalidate(context, { path: `${page}/card.png` }),
                // A forced refresh also resets the regression guard's high-water mark
                // (resources/espn.ts, gamestate:<league:>id): a stale or inflated mark makes
                // every honest payload "regress", which renders the page uncached on every request.
                () => env.ESPN_API_CACHE.delete(`gamestate:${lg === 'cfb' ? '' : `${lg}:`}${id}`),
            ];
        });
        // and a settled final's processed payload, which no deploy re-keys (resources/python.ts settledKey).
        // Only football keeps one today; the basketball keys are a harmless miss that keeps a future one covered.
        steps.push(() => (env as any).PRO_BUCKET?.delete(GAME_LEAGUES.map((lg) => settledKey(lg, id))));
        const failed = (await Promise.allSettled(steps.map(async (s) => s())))
            .flatMap((r) => (r.status === 'rejected' ? [r.reason?.message ?? String(r.reason)] : []));
        results[id] = failed.length ? `error: ${[...new Set(failed)].join('; ')}` : 'purged';
    }
    context.cache.set(false);
    const allOk = Object.values(results).every((v) => v === 'purged');
    auditAdmin(context.locals, 'purge-game',
        `ids=[${ids.join(',')}] tags=[${tags.join(',')}]`, allOk);
    return Response.json({ ok: allOk, results },
        { headers: { 'Cache-Control': 'no-store' } });
}
