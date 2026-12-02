import type { APIRoute } from 'astro';
import { retrieveSeasonPlayerRows } from '../resources/nbaShots';
import { retrievePlayerSitemapIds } from '../resources/sdv';
import { isBasketball, type BasketballLeague } from '../utils/league';
import { listedSeasons } from '../basketball/config';
import { isThinPlayerSeason, seasonFga } from '../utils/seo';
import {
    basketballSeasonPlayerEntries, careerPlayerEntries, pageSlice, parsePlayerSitemapKey, seasonPlayerEntries, urlsetXml,
} from '../utils/sitemap';

/**
 * `/sitemap-players-<league>-<season|career>-<page>.xml`, the player sitemaps
 * `/sitemap-index.xml` lists. At the site root on purpose: a sitemap may only
 * list URLs at or below its own directory, so one under `/sitemaps/` could not
 * list `/players/...`.
 *
 * A season file lists `/players/<id>?season=<year>`; the career files list each
 * player's bare `/players/<id>` once. A season file reads that season only; the
 * career files read the league whole, the same few KV-cached reads the index makes. Same cache rules as the index: a day in
 * Workers Caching, and a failed read is an uncached 503.
 *
 * A basketball file (`<league>-<season>-1`) is the season's `shot_season_players` ids -- the
 * rows the player page itself 404s without -- read through the same KV-cached call as the
 * league's players index, so the two share one read.
 */
export const prerender = false;

const CACHE = { maxAge: 60 * 60 * 24, swr: 60 * 60 * 24, tags: ['sitemap'] };

function uncached(status: number, text: string): Response {
    return new Response(text, {
        status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...(status === 503 ? { 'Retry-After': '300' } : {}) },
    });
}

const xml = (body: string, cacheControl = 'public, max-age=3600') => new Response(body, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': cacheControl },
});

async function basketballFile(context: Parameters<APIRoute>[0], league: BasketballLeague, season: number, noCache: () => void): Promise<Response> {
    let ids: string[];
    try {
        const rows = await retrieveSeasonPlayerRows(season, league);
        // a traded player has a row per team (summed); the page's own id rule (routes/basketball/player.ts); and no thin
        // past season, which the page marks noindex (utils/seo isThinPlayerSeason): a sitemap never lists a noindex URL
        const current = listedSeasons(league).at(-1)!;
        ids = [...seasonFga(rows)].filter(([id, fga]) => /^\d{1,10}$/.test(id) && !isThinPlayerSeason(fga, season, current)).map(([id]) => id).sort((a, b) => Number(a) - Number(b));
    } catch (e) {
        console.error(`player sitemap ${context.params.key}: player ids unavailable: ${e}`);
        noCache();
        return uncached(503, 'Sitemap temporarily unavailable.');
    }
    // the index lists every listed season, so a season not ingested yet is an empty urlset, not a 404; never held,
    // here or downstream, so the file fills in the hour its season is ingested
    const body = urlsetXml(basketballSeasonPlayerEntries(league, season, ids));
    if (ids.length === 0) { noCache(); return xml(body, 'no-store'); }
    try { (context as any).cache?.set(CACHE); } catch { /* cache provider absent in dev */ }
    return xml(body);
}

export const GET: APIRoute = async (context) => {
    const noCache = () => { try { (context as any).cache?.set(false); } catch { /* cache provider absent in dev */ } };
    const key = parsePlayerSitemapKey(context.params.key);
    if (!key) { noCache(); return uncached(404, 'Not found'); }
    if (isBasketball(key.league) && key.season !== 'career') return basketballFile(context, key.league, key.season, noCache);

    let ids: Map<number, string[]>;
    try {
        ids = await retrievePlayerSitemapIds(key.league, key.season === 'career' ? undefined : key.season);
    } catch (e) {
        console.error(`player sitemap ${context.params.key}: player ids unavailable: ${e}`);
        noCache();
        return uncached(503, 'Sitemap temporarily unavailable.');
    }
    const entries = key.season === 'career'
        ? careerPlayerEntries(key.league, ids)
        : seasonPlayerEntries(key.league, key.season, ids.get(key.season) ?? []);
    // past the last page (or a season with no players) is a file the index never lists
    const page = pageSlice(entries, key.page);
    if (!page) { noCache(); return uncached(404, 'Not found'); }

    try { (context as any).cache?.set(CACHE); } catch { /* cache provider absent in dev */ }
    return xml(urlsetXml(page));
};
