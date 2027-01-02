/**
 * A basketball season's Game Excitement Index ladder (ACC-2026-0628, BB-G76, inside 'bball-gei'): the index at each of the
 * 1st to 99th percentiles of the season's completed games, so the game page shades a final's number as football does
 * (utils/geiRamp.ts). Football reads a published ladder (`percentiles`); basketball's is taken here from the index column of
 * sdv-db's `{lg}.game_excitement`, the table the Best Games board ranks. No index is computed here.
 */
import { basketballSeasonCheck } from './basketballSeasonCheck';
import { retrieveRowsFrom } from './sdv';
import { BASKETBALL } from '../basketball/config';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import type { BasketballLeague } from '../utils/league';

/** The table follows the nightly ingest: the Best Games board's window. */
const TTL = 6 * 60 * 60;
/** A men's college season is about 6,300 games; the API's own cap, so a full season is one read. */
const LIMIT = 50000;
/** A season with fewer ranked games than the ladder has steps is not ranked against itself: last season's ladder is used. */
export const LADDER_MIN_GAMES = 100;

export interface GeiLadder {
    /** the season (END year) whose games the ladder is made of: the game's own, or the one before it early in a season */
    season: number
    /** the index at the 1st to 99th percentiles, ascending: the shape geiRamp reads */
    steps: { GEI: number }[]
}

/** The 1st to 99th percentiles of a season's indexes (linear between games); null with fewer than LADDER_MIN_GAMES of them. */
export function geiSteps(values: readonly (number | null | undefined)[]): { GEI: number }[] | null {
    const v = values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
    if (v.length < LADDER_MIN_GAMES) return null;
    return Array.from({ length: 99 }, (_, i) => {
        const at = (v.length - 1) * (i + 1) / 100;
        const lo = Math.floor(at);
        return { GEI: v[lo] + (v[Math.min(lo + 1, v.length - 1)] - v[lo]) * (at - lo) };
    });
}

/** The ladder a season's game is ranked against; null when neither it nor the season before has enough games. Throws on a failed read. */
export async function retrieveGeiLadder(league: BasketballLeague, season: number): Promise<GeiLadder | null> {
    for (const year of [season, season - 1]) {
        const rows = await retrieveRowsFrom<{ gei: number | null }>(BASKETBALL[league].gamesSource, 'game_excitement',
            { season: String(year), completed: 'true', select: 'game_id,season,completed,gei', limit: String(LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS,
            basketballSeasonCheck(year, LIMIT, 'game_excitement'));
        if (rows.length >= LIMIT) throw new Error(`game_excitement reached the ${LIMIT}-row cap: the read is truncated`);
        const steps = geiSteps(rows.map((r) => r.gei));
        if (steps) return { season: year, steps };
    }
    return null;
}
