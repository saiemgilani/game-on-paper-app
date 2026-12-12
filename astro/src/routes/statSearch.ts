/**
 * Page-side step of the stat-threshold search (`/search/seasons` and the /nfl twin, S15):
 * the filters, the read and the cache policy, run in the page frontmatter while the
 * response headers are open. Both pages render components/search/SeasonSearchPage.astro.
 */
import type { AstroGlobal } from 'astro';
import { parseStatFilters } from '../utils/statSearch';
import { retrievePlayerSeasonsWide, type SDVPlayerSeasonWide } from '../resources/sdv';
import { retrieveBballSeasonSearch, type BballSeasonRow } from '../resources/bballSeasonSearch';
import { BBALL_STAT_FILTERS } from '../utils/bballSeasonSearch';
import type { BasketballLeague } from '../utils/league';

/** The season boards' policy: the table moves when a season does. */
export const STAT_SEARCH_CACHE = { maxAge: 60 * 60 * 24, tags: ['season'] };

export interface StatSearchLoad {
    filters: Record<string, number>
    /** undefined: no filters, so no read; null: the read failed */
    rows: SDVPlayerSeasonWide[] | null | undefined
}

/**
 * A failed read is never cached: `cache.set(false)` emits no header and Workers Caching
 * holds a header-less 200 for ~2 hours (routes/game.ts), so it opts out explicitly.
 */
export async function loadStatSearch(Astro: AstroGlobal, league: 'cfb' | 'nfl'): Promise<StatSearchLoad> {
    Astro.locals.league = league;
    const filters = parseStatFilters(Astro.url.searchParams);
    const rows = Object.keys(filters).length ? await retrievePlayerSeasonsWide({ filters, league }) : undefined;
    try { (Astro as any).cache?.set(rows === null ? false : STAT_SEARCH_CACHE); } catch { /* cache provider absent in dev */ }
    if (rows === null) {
        try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
    }
    return { filters, rows };
}

export interface BballSeasonSearchLoad {
    filters: Record<string, number>
    /** undefined: no filters, so no read; null: a read failed */
    rows: BballSeasonRow[] | null | undefined
}

/** Basketball's twin (ACC-2026-0360, 'bball-season-search'): the same cache policy over player_season_box_rates. */
export async function loadBballSeasonSearch(Astro: AstroGlobal, league: BasketballLeague): Promise<BballSeasonSearchLoad> {
    Astro.locals.league = league;
    const filters = parseStatFilters(Astro.url.searchParams, BBALL_STAT_FILTERS);
    const got = Object.keys(filters).length ? await retrieveBballSeasonSearch(league, filters) : undefined;
    const rows = got === undefined ? undefined : got?.rows ?? null;
    // a failed read, or a list missing names to an outage, is never cached
    const uncached = got === null || got?.degraded === true;
    try { (Astro as any).cache?.set(uncached ? false : STAT_SEARCH_CACHE); } catch { /* cache provider absent in dev */ }
    if (uncached) {
        try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
    }
    return { filters, rows };
}
