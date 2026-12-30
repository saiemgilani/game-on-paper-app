/**
 * Page-side step of the all-time player leaderboards (`/all-time/players/[category]`
 * and the /nfl twin, S17): the category check, the sort, the read and the cache
 * policy. Both leagues' pages call `loadAllTime` and render
 * `components/leaderboards/AllTimePage.astro`, which reuses the season board's table.
 * The basketball boards (`/<league>/all-time/players/[category]`, 'bball-all-time') call
 * `loadBballAllTime` and render `components/leaderboards/BballAllTimePage.astro`.
 * The namespace gate (`isAllTimePath`) lives in utils/players.ts, beside isPlayerPath,
 * so the middleware never imports the Data API client.
 */
import type { AstroGlobal } from 'astro';
import type { League } from '../utils/league';
import { PLAYER_LEADERBOARD_CATEGORIES } from '../utils/seo';
import { allTimeMetrics, sortableMetrics } from '../utils/constants';
import { isFeatureEnabled } from '../utils/features';
import { retrieveAllTimePlayerSeasons, sdvIngestStamp, sdvPin, type SDVPlayerSummary, type SummaryType } from '../resources/sdv';
import { freshnessStamp } from '../utils/freshness';
import type { BasketballLeague } from '../utils/league';
import { isBballAllTimeCategory } from '../utils/bballAllTime';
import { retrieveBballCareers, type BballCareerRow } from '../resources/bballCareers';

/**
 * The first season each league's player tables hold a qualified row for. Checked
 * 2026-11-01 against the Data API, the same answer for every category:
 *   curl -H "Authorization: Bearer $KEY" \
 *     "https://data.sportsdataverse.org/v1/<cfb|nfl>/<passing|rushing|receiving>?select=season&order=season&TEPA_rank__gte=1&limit=1"
 * The last season is METRIC_YEAR, the newest season the site ranks. The NFL tables go
 * back to 1999, but the board starts at the site's first NFL season (LEAGUES.nfl.seasons,
 * 2002): allTimePlayerQuery reads `season__gte` that season, so 1999-2001 never show.
 */
export const ALL_TIME_SPAN: Record<'cfb' | 'nfl', Record<string, number>> = {
    cfb: { passing: 2004, rushing: 2004, receiving: 2004 },
    nfl: { passing: 2002, rushing: 2002, receiving: 2002 },
};

const ALL_TIME_DEFAULT_METRIC = 'TEPA';

export type AllTimePrep = { notFound: true } | { category: string; metric: string };

// An unknown category is a 404 (as on the season boards); a `?sort=` the category does
// not have falls back to the default, since it would name a column the API rejects; so does one the
// league's board hides (NFL Catch %, Nov 17 decision on #361).
export function prepareAllTime(Astro: AstroGlobal, league: League): AllTimePrep {
    Astro.locals.league = league;
    const { category } = Astro.params;
    if (!category || !PLAYER_LEADERBOARD_CATEGORIES.includes(category)) {
        return { notFound: true };
    }
    const sort = Astro.url.searchParams.get('sort');
    const metric = sort && Object.hasOwn(sortableMetrics(allTimeMetrics(category, league, isFeatureEnabled('player-box-columns', Astro.locals))), sort) ? sort : ALL_TIME_DEFAULT_METRIC;
    return { category, metric };
}

/**
 * The all-time board's Rk cells, for rows already sorted by the board's metric: the
 * position, except that equal values share the first position of their run as "T-<n>",
 * the season boards' spelling of a tie (utils/misc.ts formatRank, whose producer rank
 * 4.5 reads "T-4"). Equal means the same stored value, as the producer's season ranks do.
 */
export function allTimeRanks(values: number[]): string[] {
    return values.map((v, i) => {
        const first = values.indexOf(v);
        if (first === -1) return String(i + 1); // NaN: never equal to anything, so never tied
        return values.lastIndexOf(v) !== first ? `T-${first + 1}` : String(i + 1);
    });
}

/** The season boards' policy (astro.config.mjs routeRules "/year/[...slug]"): the board moves when a season does. */
export const ALL_TIME_CACHE = { maxAge: 60 * 60 * 24 * 3, tags: ['season'] };
/**
 * The basketball boards' page cache: a day, not three. Their career table rebuilds every night and nothing purges the
 * `season` tag on its own, so a three-day copy would sit two rebuilds behind.
 */
export const BBALL_ALL_TIME_CACHE = { maxAge: 60 * 60 * 24, tags: ['season'] };

export type AllTimeLoad = { notFound: true } | {
    category: string;
    metric: string;
    /** null: the read failed, and the page says the board is unavailable */
    rows: SDVPlayerSummary[] | null;
    stamp: ReturnType<typeof freshnessStamp> | null;
};

/**
 * The route check, the read and the cache policy, run in the page frontmatter while the
 * response headers are still open. A failed read is never cached: `cache.set(false)`
 * emits no header, and Workers Caching holds a header-less 200 for ~2 hours
 * (routes/game.ts), so one Data API timeout would serve "unavailable" to everyone.
 * Opting out is explicit, as routes/player.ts `uncacheable` does it.
 */
export async function loadAllTime(Astro: AstroGlobal, league: 'cfb' | 'nfl'): Promise<AllTimeLoad> {
    const r = prepareAllTime(Astro, league);
    if ('notFound' in r) return r;
    const pin = sdvPin(await sdvIngestStamp(league, r.category));
    const rows = await retrieveAllTimePlayerSeasons({ category: r.category as SummaryType, metric: r.metric, league, pin });
    try { (Astro as any).cache?.set(rows === null ? false : ALL_TIME_CACHE); } catch { /* cache provider absent in dev */ }
    if (rows === null) {
        try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
    }
    return { ...r, rows, stamp: rows !== null && pin?.held ? freshnessStamp(pin.version) : null };
}

export type BballAllTimeLoad = { notFound: true } | {
    category: string;
    /** null: the read failed (or the table is not loaded yet), and the page says the board is unavailable */
    rows: BballCareerRow[] | null;
};

/**
 * Basketball's twin (ACC-2026-0360, 'bball-all-time'; the middleware 404s the namespace without it): the category check
 * (a column outside utils/bballAllTime.ts BBALL_ALL_TIME_CATEGORIES is the 404), the career read and its cache policy
 * (BBALL_ALL_TIME_CACHE). A failed or empty read is never cached, for the reason above.
 */
export async function loadBballAllTime(Astro: AstroGlobal, league: BasketballLeague): Promise<BballAllTimeLoad> {
    Astro.locals.league = league;
    const { category } = Astro.params;
    if (!isBballAllTimeCategory(category)) return { notFound: true };
    const rows = await retrieveBballCareers(league, category);
    // an empty board (a table loaded before its rows) is not kept for three days either
    const keep = rows !== null && rows.length > 0;
    try { (Astro as any).cache?.set(keep ? BBALL_ALL_TIME_CACHE : false); } catch { /* cache provider absent in dev */ }
    if (!keep) {
        try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
    }
    return { category, rows };
}
