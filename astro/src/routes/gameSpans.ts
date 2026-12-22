import type { APIRoute } from 'astro';
import { isFeatureEnabled } from '../utils/features';
import { gameSourceRead } from '../utils/sourceOverride';
import { isSettledFinal, retrieveProcessedGameAsPage } from './game';
import { withoutUsageSections } from '../utils/usage';
import { laterSpans, spansDigest } from '../utils/leanGameHtml';
import { CACHE_GENERATION, olderCopyMaxAge } from '../resources/python';
import { getGameCacheConfig } from '../utils/config';
import { PAGE_CACHE_TAG } from '../utils/pageCacheTag';
import type { League } from '../utils/league';

const isGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);

/** spansUrl's parameters (utils/cacheKey.ts keeps them in spans.json's cache key): the render's CACHE_GENERATION, its
 *  source, and the digest of the spans it left out */
export const SPANS_GEN_PARAM = 'gen';
export const SPANS_SOURCE_PARAM = 'src';
export const SPANS_DIGEST_PARAM = 'h';

/**
 * The query that binds spans.json to the page that links it: the processed copy's generation, the source the page read
 * (a pin behind 'source-switch'; none for the default), and the digest of the body spans.json must answer
 * (utils/leanGameHtml.ts spansDigest).
 */
export function spansBinding(source: string | undefined, digest: string): [string, string][] {
    return [[SPANS_GEN_PARAM, CACHE_GENERATION], ...(source ? [[SPANS_SOURCE_PARAM, source] as [string, string]] : []), [SPANS_DIGEST_PARAM, digest]];
}

/**
 * 'lean-game-html': /game/<id>/spans.json (and /nfl/game/<id>/spans.json), the Team Stats spans a settled final's page
 * left out of the island's props (utils/leanGameHtml.ts), as the page would have sent them: the game route's own
 * processor read (retrieveProcessedGameAsPage: the kept settled copy, the game's pinned source) and the same
 * withoutUsageSections. 404 with the flag off, so nothing changes for anyone else, and for a game that is not a settled
 * final (the page keeps those spans inline).
 *
 * Bound to its render: spansUrl carries the page's generation, source and the digest of the spans it left out
 * (spansBinding), and a request whose answer would not be exactly those spans is a 409, never stored: a newer
 * CACHE_GENERATION, a pin set or changed since the page was cached (both checked before any read), an older
 * generation's fallback copy, or a body with another digest (a settled copy rewritten in place, a pin re-processed by a
 * newer processor). The island then shows the Game box alone, as it does for any failed load, rather than pair one
 * read's spans with another's Game box.
 *
 * Cached with the page's policy (getGameCacheConfig: a year for a final, tagged game-completed, plus PAGE_CACHE_TAG),
 * keyed on the URL and so on the binding: a page purge (tags=game-completed or html, or an id's paths in purge-game)
 * clears its spans.json with it. A preview viewer's copy is never cached (middleware.ts withPreviewCacheGuard), as the
 * page's is not. Not cached when the pin could not be read: the source is a guess then, as the page's is.
 */
export function gameSpansRoute(league: League): APIRoute {
    return async ({ params, locals, url, cache }) => {
        const noStore = { 'Cache-Control': 'no-store' };
        if (!isFeatureEnabled('lean-game-html', locals) || !isGameId(params.id)) return new Response('Not found', { status: 404, headers: noStore });
        const stale = () => new Response("These spans no longer match this page's copy of the game", { status: 409, headers: noStore });
        // one of each at most: the cache key keeps repeats (utils/cacheKey.ts), so `?gen=3&gen=3` would be another
        // cached copy, and another full read, of the same answer
        const one = (k: string) => url.searchParams.getAll(k).length === 1;
        if (!one(SPANS_GEN_PARAM) || !one(SPANS_DIGEST_PARAM) || url.searchParams.getAll(SPANS_SOURCE_PARAM).length > 1
            || url.searchParams.get(SPANS_GEN_PARAM) !== CACHE_GENERATION) return stale();
        let game;
        let pinUnknown;
        try {
            const sourceSwitch = isFeatureEnabled('source-switch', locals);
            const read = await gameSourceRead(league, params.id, sourceSwitch, null);
            const pageSource = url.searchParams.get(SPANS_SOURCE_PARAM);
            // the pin could not be read (KV failed): a page that named one cannot be checked, so try again later; one
            // that named none gets the default, which anyone may read, uncached
            if (read.unknown && pageSource !== null) return new Response('Unavailable', { status: 503, headers: noStore });
            if (!read.unknown && (read.source ?? null) !== pageSource) return stale();
            pinUnknown = read.unknown;
            game = await retrieveProcessedGameAsPage(params.id, league, read.source, sourceSwitch, read.unknown);
        } catch (e) {
            console.error(`game spans ${league}/${params.id}: ${e}`);
            return new Response('Unavailable', { status: 503, headers: noStore });
        }
        const comp = game?.header?.competitions?.[0];
        if (!game || !comp || !isSettledFinal(comp)) return new Response('Not found', { status: 404, headers: noStore });
        if (olderCopyMaxAge(game) !== null) return stale();
        const body = JSON.stringify(laterSpans(withoutUsageSections(game.advBoxScoreSpans)));
        if (await spansDigest(body) !== url.searchParams.get(SPANS_DIGEST_PARAM)) return stale();
        const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
        if (pinUnknown) Object.assign(headers, noStore);
        else {
            const config = getGameCacheConfig(comp.date, comp.status);
            cache.set({ ...config, tags: [...(config.tags ?? []), PAGE_CACHE_TAG] });
        }
        return new Response(body, { headers });
    };
}
