/**
 * The scoreboard page's data step, shared by `pages/index.astro` (cfb) and
 * `pages/nfl/index.astro`. Fetches the live scoreboard, feeds the matchup
 * dimension of the telemetry store, and sets the cache policy on the page.
 */
import type { AstroGlobal } from 'astro';
import { getCurrentScoreboard, type ESPNScheduleEvent } from '../resources/espn';
import { gopStorage } from '../utils/telemetry';
import { CACHE_TTL_MULTIPLIER, CURRENT_SEASON_CONFIG } from '../utils/config';
import type { League } from '../utils/league';
import { isFeatureEnabled } from '../utils/features';
import { parseSlateSort, type SlateRating, type SlateSort } from '../utils/slateSort';
import { netAdjEpaBySeason, nflRatingsBySeason } from '../resources/predictions';
import { summaryYearFor } from '../utils/predictions';
import { uncacheable } from './player';

export async function loadScoreboard(Astro: AstroGlobal, league: League): Promise<ESPNScheduleEvent[]> {
    Astro.locals.league = league;
    let games: ESPNScheduleEvent[] = [];
    try {
        games = await getCurrentScoreboard(true, true, league);
        // Feed the matchup dimension: one upserted gop.game_meta row per event, so
        // admin views can name a game instead of showing a bare id. The ingest path
        // batches these; the write is an ON CONFLICT upsert.
        const gop = gopStorage.getStore();
        if (gop) {
            for (const ev of games) {
                const comp = ev.competitions?.[0];
                const side = (ha: string) => comp?.competitors?.find((c: any) => c.homeAway === ha);
                const home = side("home"), away = side("away");
                if (!ev.id || !comp) continue;
                gop.events.push({ table: "game_meta", row: {
                    game_id: Number(ev.id),
                    season: (ev as any).season?.year ?? null,
                    week: (ev as any).week?.number ?? null,
                    away_abbr: away?.team?.abbreviation ?? null,
                    home_abbr: home?.team?.abbreviation ?? null,
                    away_score: away?.score != null ? Number(away.score) : null,
                    home_score: home?.score != null ? Number(home.score) : null,
                    status: comp.status?.type?.name ?? null,
                    kickoff_ts: comp.date ?? null,
                    last_seen: new Date().toISOString(),
                } });
            }
        }
        Astro.cache.set({
            maxAge: CURRENT_SEASON_CONFIG.scoreboardRefreshRate,
            swr: CURRENT_SEASON_CONFIG.scoreboardRefreshRate * CACHE_TTL_MULTIPLIER,
            tags: ["favorites-enabled", "scoreboard", `league:${league}`],
        });
    } catch (e) {
        console.error(`ERROR while fetching games for ${JSON.stringify(Astro.props)}: ${e}`)
        Astro.cache.set(false);
        Astro.response.headers.set("Cache-Control", "no-store"); // set(false) alone is cached ~2h by Workers Caching
        // make sure the page still loads
        games = [];
    }
    return games;
}

/**
 * TFD-3 'slate-sorts' (CFB scoreboard; the NFL's 'nfl-slate-sorts', with 'nfl-pregame-projection'): the sort the page asked for, with its ratings read, done in the page's
 * frontmatter. A failed ratings read falls back to the live-first order and must be uncacheable (a cached copy would
 * keep the failure for the scoreboard's whole cache window); set from SchedulePage, after its own await, that
 * opt-out landed after the response headers were built, so the failure was cached anyway. The sort itself stays in
 * SchedulePage, after its live-first sort, so ties keep that order. Undefined with the flag off: the page passes
 * nothing and the scoreboard is unchanged.
 */
export interface SlateRead { sort: SlateSort; ratings: Map<string, SlateRating> | null; unavailable: boolean }
export async function prepareSlate(Astro: AstroGlobal, league: League, season: number, games: ESPNScheduleEvent[]): Promise<SlateRead | undefined> {
    const on = league === 'cfb' ? isFeatureEnabled('slate-sorts', Astro.locals)
        : league === 'nfl' && isFeatureEnabled('nfl-slate-sorts', Astro.locals) && isFeatureEnabled('nfl-pregame-projection', Astro.locals);
    if (!on) return undefined;
    const sort = parseSlateSort(Astro.url.searchParams.get('sort'));
    if (sort === 'live') return { sort, ratings: null, unavailable: false };
    // the NFL projects only from the game's own season (resources/predictions.ts, PreGamePage.astro)
    const gameYear = Number(games[0]?.season?.year ?? season);
    const year = league === 'nfl' ? gameYear : summaryYearFor(gameYear);
    const ratings: Map<string, SlateRating> | null = await (league === 'nfl' ? nflRatingsBySeason(year) : netAdjEpaBySeason('cfb', year))
        .catch((e) => { console.error(`slate-sorts: ${league} ratings ${year}: ${e}`); return null; });
    if (ratings && ratings.size > 0) return { sort, ratings, unavailable: false };
    // the NFL before its first week's ratings: a read that worked and found none is not an outage, so the live-first
    // order is cached as usual and not called unavailable (the college read falls back to last season's ratings)
    if (ratings && league === 'nfl') return { sort: 'live', ratings: null, unavailable: false };
    uncacheable(Astro);
    return { sort: 'live', ratings: null, unavailable: true };
}
