/**
 * Page-side step of /<nba|wnba>/play, the daily mini games ('bball-mini-games', ACC-2026-0542): a day's four games (?date=, one of the last
 * 30 days; else today in New York), dealt by utils/miniGames.ts from every finished season's averages. No page is kept past midnight there: today's games change, and the oldest day closes.
 * What the reader has played is the browser's (localStorage), so one cached page serves everyone.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { retrievePlayBios, retrievePlaySeasons } from '../../resources/miniGames';
import { isFeatureEnabled } from '../../utils/features';
import { leaguePath } from '../../utils/league';
import { finishedSeason, miniGames, parseDay, secondsLeft, today, type MiniGames, type PlayLeague } from '../../utils/miniGames';
import { seasonCache, setCache, uncacheable } from './cache';

export interface MiniGamesParams { league: PlayLeague; day: string; /** the day is today's */ live: boolean; games: MiniGames }
export type MiniGamesPrep = { notFound: true } | { unavailable: true } | MiniGamesParams;
export const playHref = (league: PlayLeague, day: string | null) => `${leaguePath(league, '/play')}${day ? `?date=${day}` : ''}`;

export async function prepareMiniGames(Astro: AstroGlobal, league: PlayLeague, now = new Date()): Promise<MiniGamesPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-mini-games', Astro.locals)) return { notFound: true };
    const day = parseDay(Astro.url.searchParams.get('date'), now);
    if (!day) { uncacheable(Astro); return { notFound: true }; }
    const started = performance.now();
    try {
        const season = finishedSeason(league, day);
        const [rows, bios] = await Promise.all([retrievePlaySeasons(league, season), retrievePlayBios(league, season)]);
        const after = new Date(now.getTime() + performance.now() - started); // the reads take time, and the page is kept from here on
        const games = miniGames(league, day, rows, bios, (id, s) => {
            const t = BASKETBALL[league].teams.inSeason(id, s);
            return t && { key: t.espn_id, abbr: t.tricode, name: t.name };
        });
        const live = day === today(now);
        const { maxAge, tags } = seasonCache(league);
        // a day some table was missing for is not a day without games: what could be dealt is shown, said in the log and not kept
        const missing = [!games.mystery && 'mystery', !games.grid && 'grid', !games.five && 'five', !games.overUnder.length && 'overUnder', !bios.length && 'player_bio'].filter(Boolean);
        if (missing.length) {
            console.error(`ERROR while dealing the ${league} mini games for ${day}: nothing for ${missing.join(', ')} from ${rows.length} rows`);
            uncacheable(Astro);
        } else if (today(after) !== today(now)) uncacheable(Astro);
        else setCache(Astro, { maxAge: Math.min(maxAge, secondsLeft(after)), swr: 0, tags });
        return { league, day, live, games };
    } catch (e: any) {
        console.error(`ERROR while dealing the ${league} mini games for ${day}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
