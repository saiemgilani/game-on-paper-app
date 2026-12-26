/**
 * The reads behind /<league>/players/ranks ('bball-player-rank-table', ACC-2026-0227): the season's qualified players from
 * `{lg}.player_season_ranks` (ESPN ids; ranks among them, 1 is best) and their names from `{lg}.player_career_box`, which the ranks table
 * does not carry. Strict: a read cut at its cap is a failed read, never a short list.
 */
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, type BasketballLeague } from '../utils/league';
import { RANK_VIEWS, type RankView } from '../utils/playerRanks';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';

const TTL = 6 * 60 * 60;

export type PlayerRankRow = { athlete_id: number; team_id: number | null; games: number; minutes: number; min_minutes: number } & Record<string, number | null>;

async function read<T>(league: BasketballLeague, table: string, query: Record<string, string>, limit: number): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(BASKETBALL[league].gamesSource, table, { ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= limit) throw new Error(`${table} reached the ${limit}-row cap: the read is truncated`);
    return rows;
}

/** Every qualified player (about 280 in the NBA, 3,000 in a college season) with one view's stats: one read whatever the sort or conference. */
export const retrievePlayerRanks = (league: BasketballLeague, season: number, view: RankView): Promise<PlayerRankRow[]> =>
    read(league, 'player_season_ranks', {
        season: String(season), qualified: 'true',
        select: ['athlete_id', 'team_id', 'games', 'minutes', 'min_minutes', ...RANK_VIEWS[view].stats.flatMap((s) => (s.ranked === false ? [s.key] : [s.key, `${s.key}_rank`]))].join(','),
    }, 5000);

/** ESPN athlete id to name, for everyone whose career spans the season (about 10,000 in a college season). */
export async function retrieveRankNames(league: BasketballLeague, season: number): Promise<Map<number, string>> {
    const rows = await read<{ athlete_id: number | string; athlete_display_name: string | null }>(league, 'player_career_box',
        { first_season__lte: String(season), last_season__gte: String(season), select: 'athlete_id,athlete_display_name' }, 25000);
    return new Map(rows.flatMap((r) => (r.athlete_display_name ? [[Number(r.athlete_id), r.athlete_display_name] as const] : [])));
}

/** ESPN athlete id to the id the player pages use: the league's own for the pros, ESPN's in college (no read). */
export async function retrieveRankLinks(league: BasketballLeague, season: number): Promise<Map<number, number> | null> {
    if (!PRO_LEAGUES.includes(league)) return null;
    const col = `${league}_player_id`;
    const rows = await read<Record<string, number | string | null>>(league, 'player_crosswalk', { season: String(season), select: `espn_athlete_id,${col}` }, 2000);
    return new Map(rows.flatMap((r) => (r.espn_athlete_id && r[col] ? [[Number(r.espn_athlete_id), Number(r[col])] as const] : [])));
}
