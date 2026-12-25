/** Page-side step of the TV schedule (/tv and /nfl/tv, 'football-tv-grid'): the scoreboard's current week, held as long as the scoreboard is fresh. */
import type { AstroGlobal } from 'astro';
import { getCurrentScoreboard } from '../resources/espn';
import type { League } from '../utils/league';
import { tvDays, type TvDay } from '../utils/tvGrid';
import { setCache, uncacheable } from './basketball/cache';

/** Networks and kickoffs move a few times a week at most. */
const HOLD = { maxAge: 15 * 60, swr: 15 * 60, tags: ['season'] };

export interface TvProps { league: League; /** null: the read failed */ days: TvDay[] | null }
export async function prepareTv(Astro: AstroGlobal, league: 'cfb' | 'nfl'): Promise<TvProps> {
    Astro.locals.league = league;
    try {
        const days = tvDays(await getCurrentScoreboard(true, true, league), league);
        setCache(Astro, HOLD);
        return { league, days };
    } catch (e) {
        console.error(`ERROR while reading the ${league} TV schedule: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { league, days: null };
    }
}
