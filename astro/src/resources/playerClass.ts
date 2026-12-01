/**
 * The Data API reads behind the class filter (ACC-2026-0118, utils/classFilter.ts): one class's ESPN athlete ids from
 * the season roster, and for the college Impact board (ncaa_rapm, keyed by stats.ncaa.org ids) the same players'
 * stats.ncaa.org ids through the season's ncaa_player_crosswalk (BB-D37). Strict: a failed read throws, so a page
 * shows the board as unavailable rather than as a class with nobody in it.
 */
import { retrieveRowsFrom } from './sdv';
import { CLASS_YEARS, idKey, idSet, type PlayerClass } from '../utils/classFilter';
import { leagueSource, type League } from '../utils/league';

/** Rosters change through the season; the season pages' window. */
const TTL = 6 * 60 * 60;
/** The Data API's largest page: every roster row of one class (CFB 2026 freshmen, every division: 7,844). */
const ALL = '50000';

/** One class's ids in `season`: ESPN athlete ids, or with `ncaa` the stats.ncaa.org player ids of those athletes. */
export async function retrieveClassIds(league: League, season: number, cls: PlayerClass, ncaa = false): Promise<Set<string>> {
    const source = leagueSource(league);
    const s = String(season);
    const roster = await retrieveRowsFrom<{ athlete_id: unknown }>(source, 'rosters', { season: s, experience_years: String(CLASS_YEARS[cls]), select: 'athlete_id', limit: ALL }, TTL, true);
    const espn = idSet(roster.map((r) => r.athlete_id));
    if (!ncaa) return espn;
    const xw = await retrieveRowsFrom<{ ncaa_player_id: unknown; espn_athlete_id: unknown }>(source, 'ncaa_player_crosswalk', { season: s, select: 'ncaa_player_id,espn_athlete_id', limit: ALL }, TTL, true);
    return idSet(xw.filter((r) => espn.has(idKey(r.espn_athlete_id) ?? '')).map((r) => r.ncaa_player_id));
}
