/**
 * The Data API read behind the basketball all-time boards (ACC-2026-0360, 'bball-all-time'): a league's top careers
 * from `{lg}.player_career_box` (sdv-db #404), one read sorted by the board's column (every sort column is indexed,
 * and the generic route sorts nulls last both ways). The table names each athlete itself (`athlete_display_name`, the
 * player's newest season line), so unlike Season Search there is no name read.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import { BBALL_ALL_TIME_LIMIT } from '../utils/bballAllTime';

export interface BballCareerRow {
    athlete_id: number | string
    /** null where sdv-db's season stats table has no line for the athlete */
    athlete_display_name: string | null
    first_season: number | null
    last_season: number | null
    seasons: number | null
    /** the last season's team (that season's last game's) */
    team_id: number | null
    games: number | null
    minutes: number | null
    pts: number | null
    reb: number | null
    ast: number | null
    /** the six rates: null under 500 career minutes */
    pts_pg: number | null
    reb_pg: number | null
    ast_pg: number | null
    pts_per36: number | null
    reb_per36: number | null
    ast_per36: number | null
}

const TTL = 60 * 60 * 24;
export const CAREER_SELECT = 'athlete_id,athlete_display_name,first_season,last_season,seasons,team_id,games,minutes,pts,reb,ast,'
    + 'pts_pg,reb_pg,ast_pg,pts_per36,reb_per36,ast_per36';

/**
 * The top BBALL_ALL_TIME_LIMIT careers by `category` (a whitelisted column: utils/bballAllTime.ts), best first. A career
 * with no value there (a rate under 500 minutes, which the route sorts last) is dropped, so a rate board ranks only
 * careers past the bar. `null` when the read failed (an outage, or the 503 the route answers before the table is
 * loaded), so the page says the board is unavailable rather than empty.
 */
export async function retrieveBballCareers(league: BasketballLeague, category: string): Promise<BballCareerRow[] | null> {
    try {
        const rows = await retrieveRowsFrom<BballCareerRow>(BASKETBALL[league].gamesSource, 'player_career_box',
            { order: `-${category}`, limit: String(BBALL_ALL_TIME_LIMIT), select: CAREER_SELECT }, TTL, true, NBA_READ_TIMEOUT_MS);
        return rows.filter((r) => (r as unknown as Record<string, unknown>)[category] != null);
    } catch (err) {
        console.error(`ERROR while reading ${league} player_career_box by ${category}: ${err}`);
        return null;
    }
}
