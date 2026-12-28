/**
 * Page-side step of /nfl/coordinators ('nfl-coordinators'): one season's units on one side, every coordinator with three full seasons
 * (?view=all), or one coordinator's seasons (?coach=). A failed read answers 503 uncached, with null in the props. Talent and the expected
 * rating are Plus (utils/plus.ts CFB_BOARD_PLUS_FLAGS): a reader they are locked for gets rows without them.
 */
import type { AstroGlobal } from 'astro';
import { PUBLICATION_RETRY_SECONDS } from '../resources/sdv/publication';
import { pairedUnits, retrieveCoordinators } from '../resources/nflCoordinators';
import {
    SIDES, SORTS, coordinatorCareers, coordinatorHistory, coordinatorSeasons, seasonUnits,
    type CoordinatorCareer, type CoordinatorRow, type CoordinatorSort, type Side, type Unit,
} from '../utils/nflCoordinators';
import { LEAGUES } from '../utils/league';
import { playerSectionLocked } from '../utils/plus';
import { setCache, uncacheable } from './basketball/cache';

const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export type CoordinatorBoard =
    | { kind: 'season'; season: number; units: Unit[] }
    | { kind: 'all'; people: CoordinatorCareer[] }
    | { kind: 'coach'; id: string; name: string; rows: CoordinatorRow[] };
export interface CoordinatorsProps {
    side: Side; sort: CoordinatorSort; seasons: number[]; locked: boolean;
    /** null: the read failed */
    board: CoordinatorBoard | null;
    missingSeason?: number;
}

const PAID = { talent: null, talent_rank: null, expected: null, above_expected: null } as const;
const withoutPaid = (r: CoordinatorRow): CoordinatorRow => ({ ...r, ...PAID });

export async function prepareCoordinators(Astro: AstroGlobal): Promise<CoordinatorsProps | undefined> {
    const q = Astro.url.searchParams, locked = playerSectionLocked(Astro.locals);
    const side = SIDES.find((s) => s.key === q.get('side'))?.key ?? 'offense';
    const asked = SORTS.find((s) => s === q.get('sort')) ?? (locked ? 'rating' : 'above'), sort = locked && asked === 'above' ? 'rating' : asked;
    let rows: CoordinatorRow[];
    try {
        rows = await retrieveCoordinators();
    } catch {
        console.error('ERROR while reading the NFL coordinators');
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { side, sort, seasons: [], locked, board: null };
    }
    // Keep the published side usable while the companion unit is missing.
    const hold = pairedUnits(rows) ? HOLD : { ...HOLD, maxAge: PUBLICATION_RETRY_SECONDS, swr: 0 };
    const seasons = coordinatorSeasons(rows), view = { side, sort, seasons, locked };
    if (q.get('coach')) {
        const one = coordinatorHistory(rows, q.get('coach'));
        if (!one) return undefined; // the page's 404
        setCache(Astro, hold);
        return { ...view, board: { kind: 'coach', ...one, rows: locked ? one.rows.map(withoutPaid) : one.rows } };
    }
    if (q.get('view') === 'all') {
        setCache(Astro, hold);
        return { ...view, board: { kind: 'all', people: locked ? [] : coordinatorCareers(rows, side) } };
    }
    // A valid season can be missing during publication. Do not substitute
    // the latest season or cache an empty side as a completed ranking.
    const requested = q.get('season');
    const season = seasons.find(s => String(s) === requested)
        ?? LEAGUES.nfl.seasons.find(s => String(s) === requested) ?? seasons[0];
    const units = seasonUnits(rows, season, side, sort);
    if (!units.length) {
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { ...view, board: null, missingSeason: season };
    }
    setCache(Astro, hold);
    return { ...view, board: { kind: 'season', season, units: locked ? units.map((u) => ({ row: withoutPaid(u.row), people: u.people.map(withoutPaid) })) : units } };
}
