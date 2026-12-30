/**
 * The Data API read behind BB-G35's "against their average" (behind 'bball-game-leaders'): each side's season per-game
 * averages from the ESPN-keyed `{lg}.player_season_stats` (the game page's own athlete ids, all four leagues). The table
 * is long, one row per athlete and stat (`category`, `stat_name`, `value`), so it is read per team and pivoted here.
 * Strict, as the other game panels: an outage is never a team with no averages.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import type { SeasonAverage } from '../utils/gameLeaders';

/** The season tables' window, as the Impact box. */
const TTL = 6 * 60 * 60;
/** A roster's every stat row (~20 players x ~70 stats); a read at the cap is truncated, so it fails loud. */
const LIMIT = '5000';
const SELECT = 'athlete_id,category,stat_name,value';
/** ESPN's per-game stat names (all in the `averages` category, with `gamesPlayed`). */
const STAT: Record<string, keyof Omit<SeasonAverage, 'athleteId'>> = { gamesPlayed: 'gp', avgPoints: 'pts', avgRebounds: 'reb', avgAssists: 'ast' };

type Row = Record<string, unknown>;

/** The long rows to one average per athlete; an athlete without games played is left out. */
export function pivotSeasonAverages(rows: readonly Row[]): SeasonAverage[] {
    const by = new Map<number, SeasonAverage>();
    const conflicts = new Set<string>();
    for (const r of rows) {
        if (r.category !== 'averages' || typeof r.stat_name !== 'string' || !Object.hasOwn(STAT, r.stat_name)) continue;
        const key = STAT[r.stat_name];
        if (typeof r.athlete_id !== 'number' && !(typeof r.athlete_id === 'string' && /^\d+$/.test(r.athlete_id))) continue;
        if (typeof r.value !== 'number' && !(typeof r.value === 'string' && r.value.trim())) continue;
        const id = Number(r.athlete_id), v = Number(r.value);
        if (!Number.isSafeInteger(id) || id <= 0 || !Number.isFinite(v) || v < 0 || (key === 'gp' && !Number.isSafeInteger(v))) continue;
        const a = by.get(id) ?? { athleteId: id, gp: 0, pts: null, reb: null, ast: null };
        if (key === 'gp') a.gp = Math.max(a.gp, v);
        else {
            // Traded players can appear on both sides. Never let the read order choose a conflicting rate.
            const metric = id + ':' + key;
            if (a[key] !== null && a[key] !== v) conflicts.add(metric);
            a[key] = conflicts.has(metric) ? null : v;
        }
        by.set(id, a);
    }
    return [...by.values()].filter((a) => a.gp > 0);
}

/** Both sides' averages for one ESPN game (the readPanel signature: league, season, ESPN game id, home id, away id). */
export async function retrieveSeasonAverages(league: BasketballLeague, season: number, _espnGameId: string, homeId: number, awayId: number): Promise<SeasonAverage[]> {
    if (homeId === awayId || ![homeId, awayId].every(id => Number.isSafeInteger(id) && id > 0)) {
        throw new Error('Invalid season average team IDs');
    }
    const read = async (teamId: number) => {
        const rows = await retrieveRowsFrom<Row>(BASKETBALL[league].gamesSource, 'player_season_stats', { season: String(season), team_id: String(teamId), select: SELECT, limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
        if (rows.length >= Number(LIMIT)) throw new Error(`player_season_stats: ${rows.length} rows for team ${teamId}, at the ${LIMIT} cap`);
        return rows;
    };
    const [home, away] = await Promise.all([read(homeId), read(awayId)]);
    return pivotSeasonAverages([...home, ...away]);
}
