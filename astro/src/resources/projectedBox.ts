/**
 * The reads behind /nba/projections ('bball-projected-box', ACC-2026-0426): the season's grades by day (nba_stats.projected_box_grades, which also
 * say which days have games) and the projected box scores from yesterday on, or of one past day (nba_stats.projected_box). All strict.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { shiftDate } from '../utils/gameInfo';
import { leagueSource } from '../utils/league';
import { STATS, type BoxRow, type GradeRow } from '../utils/projectedBox';

/** Rebuilt once a day; the read's cache key carries the ingest stamp. */
const TTL = 60 * 60;
/** 15 games of about 35 players, for yesterday and each team's next game. */
const BOX_LIMIT = 3000;
/** Eight stats a day for about 170 days, twice when some rows were made before tip-off and some after. */
const GRADE_LIMIT = 4000;
const SELECT = ['game_id,game_date,team_id,opponent_team_id,is_home,tip_off,player_id,player_name,report_datetime,report_submitted,injury_status,play_prob,proj_min',
    ...STATS.map((s) => `proj_${s}`), 'proj_team_pts,games,avg_min,before_tip,built_at'].join(',');

async function read<T>(table: string, season: number, query: Record<string, string>, limit: number): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(leagueSource('nba'), table, { season: String(season), ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= limit) throw new Error(`nba ${table} ${season} filled its ${limit}-row limit`);
    return rows;
}
const day = <T extends { game_date: string }>(rows: T[]) => rows.map((r) => ({ ...r, game_date: r.game_date.slice(0, 10) }));

export interface ProjectionReads { grades: GradeRow[] | null; /** yesterday's games, which the grades may not have yet, and every later one */ near: BoxRow[] }
export async function retrieveProjections(season: number, today: string): Promise<ProjectionReads> {
    // Grades supply historical navigation but are independent of the player
    // projections. Keep a failed read distinct from a season with no grades.
    const [grades, near] = await Promise.all([
        read<GradeRow>('projected_box_grades', season, { select: 'game_date,stat,n,error,avg_error,before_tip' }, GRADE_LIMIT)
            .then(day).catch(() => {
                console.warn('NBA projected box grades unavailable');
                return null;
            }),
        read<BoxRow>('projected_box', season, { game_date__gte: shiftDate(today, -1), select: SELECT }, BOX_LIMIT),
    ]);
    return { grades, near: day(near) };
}
export const retrieveProjectedDay = async (season: number, date: string): Promise<BoxRow[]> => day(await read<BoxRow>('projected_box', season, { game_date: date, select: SELECT }, BOX_LIMIT));
/** Every player's next game, for the league minutes table ('bball-league-minutes'). */
export const retrieveNextGames = async (season: number, today: string): Promise<BoxRow[]> => day(await read<BoxRow>('projected_box', season, { game_date__gte: today, select: SELECT }, BOX_LIMIT));
