import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { isFeatureEnabled } from '../../utils/features';
import { BASKETBALL_LEAGUES } from '../../utils/league';
import { jsonResponse, safeCachePut } from '../../utils/misc';
import { rankHits, searchQuery, type SearchRow } from '../../utils/search';
import { wrappedFetch } from '../../utils/telemetry';

export const prerender = false;

const UPSTREAM = 'https://data.sportsdataverse.org/v1/search';
const TYPES = 'team,player,game';
const TTL = 60 * 60;
// Every answer depends on the viewer (the flag gate and the per-viewer drops), and Workers
// Caching holds a header-less 200 for a heuristic 2 h, so no response may enter it.
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * GET /api/search?q=&league= : the header search's proxy to the Data API's entity search,
 * which needs the bearer token and locks CORS. The upstream rows are held in KV for an hour
 * per (league, query); what this viewer may follow is decided after the cache. A bad query,
 * a league that is unknown or gated for the viewer, or any upstream failure answers [], never
 * the upstream's own message.
 */
export const GET: APIRoute = async ({ url, locals }) => {
    if (!isFeatureEnabled('site-search', locals)) return new Response(null, { status: 404, headers: NO_STORE });
    const q = searchQuery(url.searchParams.get('q'));
    const league = url.searchParams.get('league') ?? 'cfb';
    const nfl = isFeatureEnabled('nfl', locals);
    // a basketball league is searched only while its own flag shows this viewer its pages
    const basketball = BASKETBALL_LEAGUES.find((l) => l === league && isFeatureEnabled(l, locals));
    if (!q || !(league === 'cfb' || (league === 'nfl' && nfl) || basketball)) return jsonResponse([], NO_STORE);
    const rows = await upstream(q, league);
    // Keep the array contract. Only the task search preview distinguishes
    // a failed lookup from an empty result, without upstream details.
    if (rows === null) return jsonResponse([], isFeatureEnabled('task-navigation', locals)
        ? { ...NO_STORE, 'X-GOP-Search': 'unavailable' } : NO_STORE);
    // ?type= narrows the hits to one type before the cap
    const only = url.searchParams.get('type') ?? undefined;
    return jsonResponse(rankHits(rows, { players: isFeatureEnabled('player-pages', locals), nfl, basketball, only }), NO_STORE);
};

async function upstream(q: string, league: string): Promise<SearchRow[] | null> {
    const key = `search:${league}:${q.toLowerCase()}`;
    try {
        // a KV failure is a cache miss, not an empty answer
        const cached = await env.SDV_API_CACHE.get(key, 'json').catch(() => null);
        if (Array.isArray(cached)) return cached;
        const res = await wrappedFetch(`${UPSTREAM}?${new URLSearchParams({ q, league, types: TYPES })}`, {
            headers: { Authorization: `Bearer ${getSecret('SDV_AUTH_TOKEN') ?? ''}` },
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const rows = await res.json();
        if (!Array.isArray(rows)) throw new Error('not an array');
        await safeCachePut(env.SDV_API_CACHE, key, JSON.stringify(rows), TTL);
        return rows;
    } catch (e) {
        console.warn(`site search: upstream failed for ${league}: ${e}`);
        return null;
    }
}
