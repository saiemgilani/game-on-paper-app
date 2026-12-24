/**
 * The Data API reads behind the all-time series ('team-series') and team history ('team-history') pages: a team's rows of the
 * league's schedule table (LEAGUES[league].scheduleTable), home and away as two reads, every season. Strict and timed: half
 * an answer would be a wrong record, so either read failing fails the page. Both reads carry one ingest stamp, and `held` is false
 * when a load landed between them (a game could be in neither), so the page is shown but not cached.
 */
import { LEAGUES, leagueSource } from '../utils/league';
import { GAME_COLUMNS, type FootballLeague, type ScheduleRow } from '../utils/teamGames';
import { withDeadline } from './footballBestGames';
import { retrieveRowsFrom, sdvIngestStamp, sdvPin, type SdvPin } from './sdv';

/** The tables follow the nightly load; the cache key carries its stamp. */
const TTL = 24 * 60 * 60;
const TIMEOUT_MS = 8000;
const DEADLINE_MS = 10_000;
/** A team has played about 340 games in the college table (2001 on), half of them at home. */
export const TEAM_GAMES_LIMIT = 1000;

export interface GameRows { rows: ScheduleRow[]; held: boolean }

async function read(league: FootballLeague, teams: Record<string, string>, pin: SdvPin | undefined): Promise<ScheduleRow[]> {
    const rows = await withDeadline(retrieveRowsFrom<ScheduleRow>(leagueSource(league), LEAGUES[league].scheduleTable, {
        ...teams, select: GAME_COLUMNS[league], order: 'start_date', limit: String(TEAM_GAMES_LIMIT),
    }, TTL, true, TIMEOUT_MS, undefined, pin), DEADLINE_MS, 'the schedule read');
    // the API cuts a read at `limit` without saying so
    if (rows.length >= TEAM_GAMES_LIMIT) throw new Error(`${LEAGUES[league].scheduleTable} reached the ${TEAM_GAMES_LIMIT}-row limit: the read is truncated`);
    return rows;
}

async function both(league: FootballLeague, a: Record<string, string>, b: Record<string, string>): Promise<GameRows> {
    const pin = sdvPin(await sdvIngestStamp(league, LEAGUES[league].scheduleTable));
    const rows = (await Promise.all([read(league, a, pin), read(league, b, pin)])).flat();
    return { rows, held: pin?.held !== false };
}

/** Every row of one team's schedule, unplayed games included; utils/teamGames.ts keeps the finals. */
export async function retrieveTeamGameRows(league: FootballLeague, teamId: string): Promise<GameRows> {
    return both(league, { home_id: teamId }, { away_id: teamId });
}

/** Every row between two teams, either one at home. */
export async function retrieveSeriesRows(league: FootballLeague, teamId: string, opponentId: string): Promise<GameRows> {
    return both(league, { home_id: teamId, away_id: opponentId }, { home_id: opponentId, away_id: teamId });
}
