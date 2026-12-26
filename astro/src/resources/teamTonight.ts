/**
 * The reads behind /nba/teams/tonight ('bball-team-tonight', ACC-2026-0515), beside the season's daily ratings
 * (resources/currentImpact.ts): the regular season's minutes a game (nba_stats player_stats_advanced), the newest ESPN injury
 * snapshot within a few days (nba.espn_injuries: days can be skipped) and the ESPN to stats.nba.com player ids. All strict: half
 * an injury list would read as a healthy league.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { boardChecks } from './sdv/rowChecks';
import { BASKETBALL } from '../basketball/config';
import { easternDate, latestSnapshot, shiftDate } from '../utils/gameInfo';
import { leagueSource } from '../utils/league';
import type { IdPair, InjuryRow, MinutesRow } from '../utils/teamTonight';

/** The list can change through the day; the read's cache key carries the ingest stamp. */
const TTL = 60 * 60;
const SNAPSHOT_DAYS = 3;
/** A season's players: under 700. */
const PLAYER_LIMIT = 1500;
/** A day's list is about a hundred players; the window holds four of them. */
const INJURY_LIMIT = 1500;

export interface TonightReads { minutes: MinutesRow[]; injuries: InjuryRow[]; /** the snapshot's day; null when none is that recent */ listed: string | null; ids: IdPair[] }

async function read<T>(season: number, source: Parameters<typeof retrieveRowsFrom>[0], table: string, query: Record<string, string>, limit: number, check?: Parameters<typeof retrieveRowsFrom>[6]): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(source, table, { ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS, check);
    if (rows.length >= limit) throw new Error(`nba ${table} ${season} filled its ${limit}-row limit`);
    return rows;
}

/** Every player's team, games and minutes a game in the regular season so far (the trade builder reads this alone). */
export const retrieveMinutes = (season: number): Promise<MinutesRow[]> =>
    read(season, leagueSource('nba'), 'player_stats_advanced', { season: String(season), season_type: 'Regular Season', select: 'player_id,player_name,team_id,gp,min' }, PLAYER_LIMIT, boardChecks.players);

export async function retrieveTonight(season: number, nowIso: string): Promise<TonightReads> {
    const s = String(season);
    const games = BASKETBALL.nba.gamesSource;
    const today = easternDate(nowIso)!;
    const [minutes, window, ids] = await Promise.all([
        retrieveMinutes(season),
        read<InjuryRow>(season, games, 'espn_injuries', { as_of_date__gte: shiftDate(today, -SNAPSHOT_DAYS), as_of_date__lte: today, select: 'as_of_date,athlete_id,athlete_display_name,status,detail_type,detail_return_date' }, INJURY_LIMIT),
        read<IdPair>(season, games, 'player_crosswalk', { season: s, select: 'espn_athlete_id,nba_player_id' }, PLAYER_LIMIT),
    ]);
    const listed = latestSnapshot(window);
    return { minutes, injuries: window.filter((r) => r.as_of_date === listed), listed, ids };
}
