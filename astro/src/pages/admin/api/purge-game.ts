import type { APIRoute } from 'astro';
import { collectInvalidationTags } from 'astro/cache/provider-utils';
import * as workers from 'cloudflare:workers';
import { env } from 'cloudflare:workers';
import { auditAdmin } from '../../../utils/telemetry';
import { brokenUpload, capRequest, tooLarge } from '../../../utils/feedback';
import { settledKey } from '../../../resources/python';
import { enqueue, jobsOn } from '../../../resources/jobs';
import { BASKETBALL_LEAGUES, PREFIXED_LEAGUES, leaguePath, type League } from '../../../utils/league';
import { PAGE_CACHE_TAG } from '../../../utils/pageCacheTag';

/** every league with game pages: an id is purged under each, since the caller need not say which */
const GAME_LEAGUES: readonly League[] = ['cfb', ...PREFIXED_LEAGUES];
/** the leagues with a spans.json route (pages/game/[id]/spans.json.ts, pages/nfl/game/[id]/spans.json.ts) */
const SPANS_LEAGUES: readonly League[] = ['cfb', 'nfl'];

export const prerender = false;

// Purge cached pages from inside the Worker. Workers Caching is scoped to the
// Worker: no zone-level purge (dashboard, API, Terraform) reaches it, only
// ctx.cache.purge -- which Astro exposes as cache.invalidate. Behind /admin
// basic auth.
//   ?tags=game-completed          every final game page (after a parser fix)
//   ?ids=401856766,401864570      specific games (also resets their regression mark)
//   &queue=1                      what the rate limit refuses is queued, not waited for ('queue-purges')
//   ?tags=league-flip             every cached page's Header, after a league flag or a Header flag goes
//                                 public (TAG_PRESETS below)
// Both may be combined. The API-layer response cache is keyed on the sport's processor
// version, so a deploy that changes what processes a game already invalidates it;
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

export type WorkersPurge = (o: { tags: string[] }) => Promise<{ success?: boolean; errors?: unknown[] } | undefined>;

/** Workers Caching's purge, when this runs on Workers (dev and tests have none). */
export function workersPurge(): WorkersPurge | undefined {
    try {
        const c = (workers as any).cache;
        return typeof c?.purge === 'function' ? (o) => c.purge(o) : undefined;
    } catch {
        return undefined; // a module mock without a `cache` export
    }
}

/** The most tags one purge call takes (the purge API's "max operations per request"). */
export const PURGE_MAX_TAGS = 100;
/** the purge API's "Unable to purge, rate limit reached" */
const RATE_LIMITED = 1134;
/**
 * The waits before each retry of a rate-limited purge call. Workers Caching always gets the Free tier's purge limit
 * (5 calls a minute, a bucket of 25), so a call comes back every 12 s. Mutable so the tests need not wait.
 */
export const PURGE_RETRY = { delaysMs: [15_000, 30_000] };

/**
 * Purge the tags in calls of at most PURGE_MAX_TAGS, one after another, and return each failed call's error by tag.
 * A call refused with 1134 is retried after PURGE_RETRY's waits; any other failure is not. Once a call is still
 * rate-limited after every retry, the calls left are not made (each of their tags gets that error, marked not
 * attempted). A call that succeeds on a retry does not stop the run, so a long id list can wait once per call past
 * the bucket (about 15 s each). Workers Caching's purge resolves
 * `{ success: false, errors }` instead of rejecting (worker.ts checks it for the cron), and Astro's Cloudflare
 * provider awaits it and drops the result, so this calls it directly: through cache.invalidate a failed purge reads
 * as done. `delaysMs`: those waits; none for a queued purge, which waits between its tries instead (resources/jobs.ts).
 */
export async function purgeInCalls(purge: WorkersPurge, tags: string[], delaysMs = PURGE_RETRY.delaysMs): Promise<Map<string, string>> {
    const failed = new Map<string, string>();
    let drained: string | undefined;
    for (let i = 0; i < tags.length; i += PURGE_MAX_TAGS) {
        const batch = tags.slice(i, i + PURGE_MAX_TAGS);
        let error = drained && `not attempted: ${drained}`;
        for (let attempt = 0; !drained; attempt++) {
            try {
                const res = await purge({ tags: batch });
                if (!res || res.success !== false) { error = undefined; break; }
                error = `purge failed: ${JSON.stringify(res.errors ?? [])}`;
                const limited = (res.errors ?? []).some((e: any) => e?.code === RATE_LIMITED);
                if (!limited) break;
                if (attempt >= delaysMs.length) { drained = error; break; }
            } catch (e: any) {
                // a rejection with an empty message is still a failure
                error = e?.message || String(e) || 'purge threw';
                break;
            }
            await new Promise((r) => setTimeout(r, delaysMs[attempt]));
        }
        if (error) for (const t of batch) failed.set(t, error);
    }
    return failed;
}

/**
 * One game's cached addresses in one league: its page, its share card, which caches for up to a year once final (a
 * re-purge after a source pin changes, utils/sourceOverride.ts, has to reach it too), and its spans.json
 * ('lean-game-html', routes/gameSpans.ts), cached as the page is: the re-rendered page reads the same URL.
 */
function gamePaths(league: League, id: string): string[] {
    const page = leaguePath(league, `/game/${id}`);
    return [page, `${page}/card.png`, ...(SPANS_LEAGUES.includes(league) ? [`${page}/spans.json`] : [])];
}
/** the same as the tags a purge takes (the provider's `astro-path:` ones) */
export const gamePurgeTags = (league: League, id: string): string[] => gamePaths(league, id).flatMap((path) => collectInvalidationTags({ path }));

/** 'queue-purges': hand the tags a purge could not clear to the queue, PURGE_MAX_TAGS to a message. True: it has them all. */
async function queuePurge(tags: string[]): Promise<boolean> {
    for (let i = 0; i < tags.length; i += PURGE_MAX_TAGS) {
        if (!(await enqueue('purge', { tags: tags.slice(i, i + PURGE_MAX_TAGS) }))) return false;
    }
    return true;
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
        // thousands of ids at most; the purge workflow and /admin send them in the query string
        const capped = await capRequest(context.request, 64 * 1024).catch(() => undefined); // undefined: the upload broke off
        if (capped === undefined) return brokenUpload();
        if (capped === null) return tooLarge();
        try {
            const body = (await capped.json()) as { ids?: unknown[]; tags?: unknown[] } | undefined;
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

    // An ESPN game id belongs to one league, but the caller need not say which: purging the other leagues' paths and
    // marks is a harmless miss.
    const idPaths = new Map<string, string[]>(ids.map((id) => [id, GAME_LEAGUES.flatMap((lg) => gamePaths(lg, id))] as [string, string[]]));
    // what failed for each result key (`tag:<t>` or an id); every step runs even when one fails, so one league's
    // error leaves no other stale
    const errors = new Map<string, Set<string>>([...tags.map((t) => `tag:${t}`), ...ids].map((k) => [k, new Set<string>()] as [string, Set<string>]));
    // The KV marks and R2 settled copies go first: a page purged before its settled copy was gone could re-render from
    // that copy, during a later purge call or a retry wait, and cache the stale game again (a final caches for a year).
    for (const id of ids) {
        const steps = [
            // A forced refresh also resets the regression guard's high-water mark (resources/espn.ts,
            // gamestate:<league:>id): a stale or inflated mark makes every honest payload "regress", which renders
            // the page uncached on every request.
            ...GAME_LEAGUES.map((lg) => () => env.ESPN_API_CACHE.delete(`gamestate:${lg === 'cfb' ? '' : `${lg}:`}${id}`)),
            // and a settled final's processed payload, which no deploy re-keys (resources/python.ts settledKey).
            // Only football keeps one today; the basketball keys are a harmless miss that keeps a future one covered.
            () => (env as any).PRO_BUCKET?.delete(GAME_LEAGUES.map((lg) => settledKey(lg, id))),
        ];
        for (const r of await Promise.allSettled(steps.map(async (s) => s()))) {
            if (r.status === 'rejected') errors.get(id)!.add(r.reason?.message ?? String(r.reason));
        }
    }
    const queued = new Set<string>();
    const purge = workersPurge();
    if (purge) {
        // One purge for the tags and every id's paths (as the provider's `astro-path:` tags), in calls of at most
        // PURGE_MAX_TAGS. A call per path spent 12 calls an id, so the Free tier's bucket of 25 ran dry on the
        // third id of a batch (code 1134).
        const owners = new Map<string, string[]>();
        const own = (tag: string, key: string) => owners.set(tag, [...(owners.get(tag) ?? []), key]);
        for (const t of tags) own(t, `tag:${t}`);
        for (const [id, paths] of idPaths) for (const p of paths) for (const t of collectInvalidationTags({ path: p })) own(t, id);
        // ?queue=1 (/admin's form) with 'queue-purges' on: what the rate limit refuses goes to the queue, instead of holding the
        // request through the waits. The purge workflow never asks: its green run has to mean the pages are cleared, since the
        // deploy after it goes by that (deploy.yml).
        const later = q.get('queue') === '1' && jobsOn('purge');
        const failed = await purgeInCalls(purge, [...owners.keys()], later ? [] : undefined);
        const limited = later ? [...failed].filter(([, e]) => e.includes(`"code":${RATE_LIMITED}`)).map(([t]) => t) : [];
        if (limited.length) {
            const taken = await queuePurge(limited);
            const still = taken ? new Map<string, string>() : await purgeInCalls(purge, limited);
            for (const tag of limited) {
                failed.delete(tag);
                if (still.has(tag)) failed.set(tag, still.get(tag)!);
                if (taken) for (const key of owners.get(tag) ?? []) queued.add(key);
            }
        }
        for (const [tag, error] of failed) {
            for (const key of owners.get(tag) ?? []) errors.get(key)!.add(error);
        }
    } else {
        // dev and the tests: Astro's cache.invalidate
        if (tags.length) {
            try {
                await context.cache.invalidate({ tags });
            } catch (e: any) {
                for (const t of tags) errors.get(`tag:${t}`)!.add(e?.message ?? String(e));
            }
        }
        for (const [id, paths] of idPaths) {
            for (const r of await Promise.allSettled(paths.map(async (path) => context.cache.invalidate({ path })))) {
                if (r.status === 'rejected') errors.get(id)!.add(r.reason?.message ?? String(r.reason));
            }
        }
    }
    const results: Record<string, string> = Object.fromEntries(
        [...errors].map(([key, e]) => [key, e.size ? `error: ${[...e].join('; ')}` : queued.has(key) ? 'queued' : 'purged']));
    context.cache.set(false);
    const allOk = Object.values(results).every((v) => v === 'purged' || v === 'queued');
    auditAdmin(context.locals, 'purge-game',
        `ids=[${ids.join(',')}] tags=[${tags.join(',')}]${queued.size ? ` (${queued.size} queued)` : ''}`, allOk);
    return Response.json({ ok: allOk, results },
        { headers: { 'Cache-Control': 'no-store' } });
}
