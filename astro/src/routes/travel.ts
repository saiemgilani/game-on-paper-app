/**
 * Page-side step of the travel board (/travel, 'cfb-travel'): the season, order and team the URL asks for. A failed read answers 503 uncached
 * and leaves `rows` null.
 */
import type { AstroGlobal } from 'astro';
import { retrieveTravel } from '../resources/travel';
import { METRIC_YEAR } from '../utils/constants';
import { TRAVEL_FIRST_SEASON, TRAVEL_SORTS, travelBoard, type TravelGame, type TravelRow, type TravelSort } from '../utils/travel';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
import { setCache, uncacheable } from './basketball/cache';

const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export interface TravelProps {
    season: number; seasons: number[]; sort: TravelSort;
    /** every team, in the order asked for; null when a read failed */
    rows: TravelRow[] | null;
    /** the team picked and its games, oldest first */
    team: { row: TravelRow; games: TravelGame[] } | null;
    /** past the Plus paywall's edge: the teams with the most miles only. The team and order of the address are ignored */
    locked: boolean;
}

export async function prepareTravel(Astro: AstroGlobal): Promise<TravelProps> {
    Astro.locals.league = 'cfb';
    const locked = playerSectionLocked(Astro.locals);
    const q = Astro.url.searchParams, asked = (!locked && q.get('sort')) || '', sort = Object.hasOwn(TRAVEL_SORTS, asked) ? (asked as TravelSort) : 'miles';
    const seasons = Array.from({ length: METRIC_YEAR - TRAVEL_FIRST_SEASON + 1 }, (_, i) => METRIC_YEAR - i), season = seasons.find((s) => String(s) === q.get('season')) ?? METRIC_YEAR;
    try {
        const games = await retrieveTravel(season), rows = travelBoard(games, sort), row = locked ? undefined : rows.find((r) => String(r.team) === q.get('team'));
        setCache(Astro, HOLD);
        return { season, seasons, sort, rows: locked ? rows.slice(0, PLUS_TEASER_ROWS) : rows, team: row ? { row, games: games.filter((g) => g.team === row.team) } : null, locked };
    } catch (e) {
        console.error(`ERROR while reading the ${season} travel board: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { season, seasons, sort, rows: null, team: null, locked };
    }
}
