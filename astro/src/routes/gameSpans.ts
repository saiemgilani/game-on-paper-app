import type { APIRoute } from 'astro';
import { isFeatureEnabled } from '../utils/features';
import { gameSourceRead } from '../utils/sourceOverride';
import { isSettledFinal, retrieveProcessedGameAsPage } from './game';
import { withoutUsageSections } from '../utils/usage';
import { laterSpans } from '../utils/leanGameHtml';
import { CACHE_GENERATION, olderCopyMaxAge } from '../resources/python';
import { getGameCacheConfig } from '../utils/config';
import { PAGE_CACHE_TAG } from '../utils/pageCacheTag';
import type { League } from '../utils/league';

const isGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);

/** spansUrl's parameters (utils/cacheKey.ts keeps both in the cache key): the render's CACHE_GENERATION and its source */
export const SPANS_GEN_PARAM = 'gen';
export const SPANS_SOURCE_PARAM = 'src';

/**
 * The query that binds spans.json to the page that links it: the processed copy's generation, and the source the page
 * read (a pin behind 'source-switch'), none for the default.
 */
export function spansBinding(source: string | undefined): [string, string][] {
    return [[SPANS_GEN_PARAM, CACHE_GENERATION], ...(source ? [[SPANS_SOURCE_PARAM, source] as [string, string]] : [])];
}

/**
 * 'lean-game-html': /game/<id>/spans.json (and /nfl/game/<id>/spans.json), the Team Stats spans a settled final's page
 * left out of the island's props (utils/leanGameHtml.ts), as the page would have sent them: the game route's own
 * processor read (retrieveProcessedGameAsPage: the kept settled copy, the game's pinned source) and the same
 * withoutUsageSections. 404 with the flag off, so nothing changes for anyone else, and for a game that is not a settled
 * final (the page keeps those spans inline).
 *
 * Bound to its render: spansUrl carries the page's generation and source (spansBinding), and a request whose read would
 * not be that render's (a newer CACHE_GENERATION, an older generation's fallback copy, a pin set or changed since the
 * page was cached) is a 409, never stored. The island then shows the Game box alone, as it does for any failed load,
 * rather than pair one read's spans with another's Game box.
 *
 * Cached as the page is (getGameCacheConfig: a year for a final, tagged game-completed, plus PAGE_CACHE_TAG), keyed on
 * the URL and so on the binding: a page purge (tags=game-completed or html, or an id's paths in purge-game) clears its
 * spans.json with it. Not cached when the pin could not be read: the source is a guess then, as the page's is.
 */
export function gameSpansRoute(league: League): APIRoute {
    return async ({ params, locals, url, cache }) => {
        const noStore = { 'Cache-Control': 'no-store' };
        if (!isFeatureEnabled('lean-game-html', locals) || !isGameId(params.id)) return new Response('Not found', { status: 404, headers: noStore });
        const stale = () => new Response('This page is older than its spans: reload it', { status: 409, headers: noStore });
        // one of each at most: the cache key keeps repeats (utils/cacheKey.ts), so `?gen=3&gen=3` would be another
        // cached copy, and another full read, of the same answer
        if (url.searchParams.getAll(SPANS_GEN_PARAM).length !== 1 || url.searchParams.getAll(SPANS_SOURCE_PARAM).length > 1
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
            game = await retrieveProcessedGameAsPage(params.id, league, read.source, sourceSwitch);
        } catch (e) {
            console.error(`game spans ${league}/${params.id}: ${e}`);
            return new Response('Unavailable', { status: 503, headers: noStore });
        }
        const comp = game?.header?.competitions?.[0];
        if (!game || !comp || !isSettledFinal(comp)) return new Response('Not found', { status: 404, headers: noStore });
        if (olderCopyMaxAge(game) !== null) return stale();
        const body = JSON.stringify(laterSpans(withoutUsageSections(game.advBoxScoreSpans)));
        const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
        if (pinUnknown) Object.assign(headers, noStore);
        else {
            const config = getGameCacheConfig(comp.date, comp.status);
            cache.set({ ...config, tags: [...(config.tags ?? []), PAGE_CACHE_TAG] });
        }
        return new Response(body, { headers });
    };
}
