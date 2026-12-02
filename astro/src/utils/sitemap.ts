/**
 * The sitemap's shared pieces: the XML both files write, the season `lastmod`
 * rules, and the player sitemaps (`/sitemap-players-<league>-<season|career>-<page>.xml`)
 * that `/sitemap-index.xml` lists beside the prerendered `/sitemap.xml`: football's
 * (cfb, nfl) and each basketball league's (nba, wnba, mbb, wbb).
 *
 * Pure: the pages under `src/pages/sitemap*` do the Data API reads
 * (`retrievePlayerSitemapIds`) and hand the ids here.
 */

import { listedSeasons } from '../basketball/config';
import { basketballPath, seasonQuery } from '../nba/hrefs';
import { CURRENT_YEAR } from './constants';
import { FLAGS } from './features';
import { BASKETBALL_LEAGUES, isBasketball, LEAGUES, type BasketballLeague, type League } from './league';
import { playerPath } from './players';

export const ORIGIN = 'https://gameonpaper.com';

/**
 * `lastmod` is the whole point of the sitemap.
 *
 * Googlebot was fetching 407 distinct game pages in 12 hours -- essentially all
 * cache misses, each costing a full model run -- because with no sitemap it
 * discovers by exhaustive crawling and re-crawls to test freshness. A finished
 * season cannot change, so pinning its pages to a date in the past tells Google
 * to stop re-fetching them. Note Crawl-delay in robots.txt does NOT apply to
 * Googlebot; it ignores that directive, so lastmod is the real control.
 */
export function seasonLastmod(year: number): string {
    // seasons end in early January; anything before CURRENT_YEAR is frozen
    return year < CURRENT_YEAR ? `${year + 1}-01-15` : new Date().toISOString().slice(0, 10);
}

export type SitemapEntry = { loc: string; lastmod: string; changefreq: string; priority: string };

export function urlsetXml(entries: SitemapEntry[]): string {
    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        entries.map((e) =>
            `  <url><loc>${ORIGIN}${e.loc}</loc><lastmod>${e.lastmod}</lastmod>` +
            `<changefreq>${e.changefreq}</changefreq><priority>${e.priority}</priority></url>`
        ).join('\n') +
        `\n</urlset>\n`;
}

export function sitemapIndexXml(files: { loc: string; lastmod: string }[]): string {
    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        files.map((f) => `  <sitemap><loc>${ORIGIN}${f.loc}</loc><lastmod>${f.lastmod}</lastmod></sitemap>`).join('\n') +
        `\n</sitemapindex>\n`;
}

/**
 * URLs per player sitemap file. The protocol caps a file at 50,000 URLs and 50MB
 * uncompressed; a player entry is under 200 bytes, so 10,000 is ~2MB a file.
 * The biggest season today (CFB 2025) is ~4,500 players, so a season is one file
 * until it more than doubles; the career file is the one that pages.
 */
export const PLAYER_SITEMAP_PAGE_SIZE = 10_000;

/**
 * Which leagues get player sitemaps. A sitemap is for crawlers -- no viewer holds a
 * preview cookie, and the response is cached for everyone -- so it follows the
 * flags' PUBLIC state, exactly as `/sitemap.xml` does: no football player URL while
 * 'player-pages' is not 'on', no /nfl one while 'nfl' is not, and a basketball
 * league's only once its own flag is: `/<league>/players/<id>` is gated by the
 * league flag alone (middleware), not by 'player-pages'.
 */
export function playerSitemapLeagues(): League[] {
    const football: League[] = FLAGS['player-pages'] !== 'on' ? [] : FLAGS['nfl'] === 'on' ? ['cfb', 'nfl'] : ['cfb'];
    return [...football, ...BASKETBALL_LEAGUES.filter((lg) => FLAGS[lg] === 'on')];
}

/** One player sitemap file: a league, a season (or the career pages), a 1-based page. */
export type PlayerSitemapKey = { league: League; season: number | 'career'; page: number };

export function playerSitemapPath(k: PlayerSitemapKey): string {
    return `/sitemap-players-${k.league}-${k.season}-${k.page}.xml`;
}

/**
 * The `[key]` of `/sitemap-players-[key].xml`, or null for anything this file
 * never writes: an unpublished league, a season the league does not have, a
 * page `0` or `01` (one spelling per file, so no duplicate sitemap URLs). A
 * basketball league has one file per listed season, page 1, and no career file.
 */
export function parsePlayerSitemapKey(key: string | undefined): PlayerSitemapKey | null {
    const m = /^(cfb|nfl|nba|wnba|mbb|wbb)-(\d{4}|career)-([1-9]\d{0,5})$/.exec(key ?? '');
    if (!m) return null;
    const league = m[1] as League;
    if (!playerSitemapLeagues().includes(league)) return null;
    const season = m[2] === 'career' ? 'career' : Number(m[2]);
    if (isBasketball(league)) {
        return season !== 'career' && listedSeasons(league).includes(season) && m[3] === '1' ? { league, season, page: 1 } : null;
    }
    if (season !== 'career' && !LEAGUES[league].seasons.includes(season)) return null;
    return { league, season, page: Number(m[3]) };
}

export const pageCount = (n: number, size = PLAYER_SITEMAP_PAGE_SIZE): number => Math.ceil(n / size);

/** Page `page` (1-based) of `items`, or null past the last page -- an empty list has none. */
export function pageSlice<T>(items: T[], page: number, size = PLAYER_SITEMAP_PAGE_SIZE): T[] | null {
    if (page < 1 || page > pageCount(items.length, size)) return null;
    return items.slice((page - 1) * size, page * size);
}

/**
 * A season's player pages, `/players/<espn id>?season=<year>` (league-prefixed).
 * The season is in the URL because it is in the page's canonical: each season is
 * its own page, and a finished one is frozen, so it gets that season's lastmod.
 */
export function seasonPlayerEntries(league: League, season: number, ids: string[]): SitemapEntry[] {
    const lastmod = seasonLastmod(season);
    const changefreq = season < CURRENT_YEAR ? 'yearly' : 'daily';
    return ids.map((id) => ({ loc: playerPath(league, id, season), lastmod, changefreq, priority: '0.4' }));
}

/**
 * The career pages, bare `/players/<espn id>`, once per player across every season.
 * A career moves only while the player does, so it carries his latest season's
 * lastmod: a retired player's is frozen like any finished season.
 */
export function careerPlayerEntries(league: League, idsBySeason: Map<number, string[]>): SitemapEntry[] {
    const latest = new Map<string, number>();
    for (const [season, ids] of idsBySeason) {
        for (const id of ids) latest.set(id, Math.max(season, latest.get(id) ?? season));
    }
    return [...latest.keys()].sort((a, b) => Number(a) - Number(b)).map((id) => {
        const season = latest.get(id)!;
        return {
            loc: playerPath(league, id),
            lastmod: seasonLastmod(season),
            changefreq: season < CURRENT_YEAR ? 'yearly' : 'weekly',
            priority: '0.5',
        };
    });
}

/** Every player sitemap file for a league, career pages first, then seasons newest first. */
export function playerSitemapFiles(league: League, idsBySeason: Map<number, string[]>): { loc: string; lastmod: string }[] {
    const today = new Date().toISOString().slice(0, 10);
    const files: { loc: string; lastmod: string }[] = [];
    const career = careerPlayerEntries(league, idsBySeason).length;
    for (let page = 1; page <= pageCount(career); page++) {
        files.push({ loc: playerSitemapPath({ league, season: 'career', page }), lastmod: today });
    }
    for (const season of [...idsBySeason.keys()].sort((a, b) => b - a)) {
        // a season's URL count is its id count: one URL per player
        for (let page = 1; page <= pageCount(idsBySeason.get(season)!.length); page++) {
            files.push({ loc: playerSitemapPath({ league, season, page }), lastmod: seasonLastmod(season) });
        }
    }
    return files;
}

// ------------------------------------------------------------- basketball

/**
 * When a basketball season (named by its END year) is over: the NBA Finals end in June, the
 * WNBA Finals in October, the NCAA tournaments in April. A date safely after each, and the
 * seasons that ran late: the NBA's 2019-20 bubble (Finals to 2020-10-11) and 2020-21 (to 2021-07-20).
 */
const BASKETBALL_SEASON_OVER: Record<BasketballLeague, string> = { nba: '07-01', wnba: '11-01', mbb: '04-30', wbb: '04-30' };
const BASKETBALL_SEASON_OVER_LATE: Partial<Record<BasketballLeague, Record<number, string>>> = { nba: { 2020: '2020-10-15', 2021: '2021-07-25' } };

/**
 * A basketball season's `lastmod`: today while it is being played, then frozen at the day it is
 * over, so a finished season -- the current one too, through its off-season -- stops being re-fetched.
 */
export function basketballSeasonLastmod(league: BasketballLeague, season: number, today = new Date().toISOString().slice(0, 10)): string {
    const over = BASKETBALL_SEASON_OVER_LATE[league]?.[season] ?? `${season}-${BASKETBALL_SEASON_OVER[league]}`;
    return over < today ? over : today;
}

/**
 * A basketball season's player pages, each at its canonical URL (NbaPlayerRoute's `canonicalPath`):
 * `/<league>/players/<id>` for the league's current season, `?season=<year>` for the others.
 * Unlike football there is no career page: the bare URL IS the current season's page, so it is
 * listed once, in the current season's file, for exactly the players that season has.
 */
export function basketballSeasonPlayerEntries(league: BasketballLeague, season: number, ids: string[]): SitemapEntry[] {
    const seasons = listedSeasons(league);
    const current = seasons[seasons.length - 1];
    const today = new Date().toISOString().slice(0, 10);
    const lastmod = basketballSeasonLastmod(league, season, today);
    const changefreq = lastmod < today ? 'yearly' : 'daily';
    const priority = season === current ? '0.5' : '0.4';
    return ids.map((id) => ({ loc: `${basketballPath(league, `/players/${id}`)}${seasonQuery(season, current)}`, lastmod, changefreq, priority }));
}

/**
 * A basketball league's player sitemap files, newest season first: one per listed season, page 1.
 * Listed without reading a single id, so the index's Data API budget stays football's alone (see
 * SITEMAP_FETCH_BUDGET). One file holds a whole season: its read (`shot_season_players`) fails loud at
 * the Data API's 50,000-row cap, the protocol's per-file URL cap, and a college season is ~5k rows.
 *
 * The file's own `lastmod` follows its season's, with one exception: the season just before the
 * current one. Its file was rewritten when the league moved on (every bare URL became `?season=`, the
 * day LAST_KNOWN_SEASON was bumped, months after that season was over), and the repo records no date
 * for that bump, so the file keeps today's date: a crawler that read it before the bump refetches it.
 * One file per league is re-read; every older one stays frozen.
 */
export function basketballPlayerSitemapFiles(league: BasketballLeague, today = new Date().toISOString().slice(0, 10)): { loc: string; lastmod: string }[] {
    const seasons = listedSeasons(league);
    const current = seasons[seasons.length - 1];
    return [...seasons].reverse().map((season) => ({
        loc: playerSitemapPath({ league, season, page: 1 }),
        lastmod: season === current - 1 ? today : basketballSeasonLastmod(league, season, today),
    }));
}
