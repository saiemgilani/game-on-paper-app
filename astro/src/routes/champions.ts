/**
 * Page-side step of the champions pages (S13, 'champions'): `/history/champions` and `/nfl/history/champions`. The read
 * and the cache policy run in the page frontmatter while the response headers are open; both pages render
 * components/history/ChampionsPage.astro. The middleware 404s both paths while the flag is off (utils/champions.ts
 * isChampionsPath).
 */
import type { AstroGlobal } from 'astro';
import { retrieveTitleGames } from '../resources/champions';
import { missingSeasons, type ChampionsLeague, type TitleGame } from '../utils/champions';
import { LEAGUES } from '../utils/league';
import { setCache, uncacheable } from './basketball/cache';

/** The Best Games boards' hold, tagged with the league so a purge of it clears the page. */
export const championsCache = (league: ChampionsLeague) => ({ maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: [league] });
/** A list missing a season it should hold: shown (every row on it is sure), logged, and held 15 minutes, no stale serving. */
export const championsGapCache = (league: ChampionsLeague) => ({ maxAge: 15 * 60, swr: 0, tags: [league] });

export interface ChampionsData {
    league: ChampionsLeague;
    games: TitleGame[];
}

/**
 * A failed read is `{ unavailable }`, never cached: the page answers 503. So is an answer with no title game at all,
 * since every season from the first one listed has one: empty tables are an outage, not history. A season inside the
 * list that no rule could pick (utils/champions.ts missingSeasons) is logged and shortens the hold.
 */
export async function loadChampions(Astro: AstroGlobal, league: ChampionsLeague): Promise<ChampionsData | { unavailable: true }> {
    Astro.locals.league = league;
    let games: TitleGame[];
    try {
        games = await retrieveTitleGames(league);
    } catch (err) {
        console.error(`ERROR while reading the ${league} champions: ${err}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    if (games.length === 0) {
        console.error(`ERROR: the ${league} schedule tables answered without a title game`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    const missing = missingSeasons(league, games, LEAGUES[league].seasons[0]);
    if (missing.length) console.error(`ERROR: the ${league} champions list has no title game for ${missing.join(', ')}`);
    setCache(Astro, missing.length ? championsGapCache(league) : championsCache(league));
    return { league, games };
}
