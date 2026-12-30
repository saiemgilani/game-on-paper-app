/**
 * The Data API reads behind the football Best Games boards (ACC-2026-0363, 'football-best-games'): sdv-db's
 * `{cfb,nfl}.game_excitement` (sdv-py cfb_game_excitement / nfl_game_excitement: one row per game, Game on Paper's GEI,
 * lead changes and biggest WP swing, ranked within the season) and the season's ESPN schedule (`cfb.schedule`,
 * `nfl.espn_schedule`: LEAGUES[league].scheduleTable) for each game's day, teams and score. Both are ESPN-keyed, so
 * `game_excitement.game_id` is the schedule's `game_id`. The schedule rows are mapped onto the basketball board's row
 * shape, so utils/bestGames.ts joins, filters and orders them unchanged. Reads are strict: an outage is never an empty season.
 */
import { retrieveRowsFrom } from './sdv';
import { readDeadline } from '../utils/readDeadline';
import { LEAGUES, leagueSource } from '../utils/league';
import type { BestGameScheduleRow, GameExcitementRow } from './bestGames';

export type FootballBoardLeague = 'cfb' | 'nfl';

/** Both tables follow the nightly ingest: the season pages' window. */
const TTL = 6 * 60 * 60;
/** A college season is ~950 games with a GEI and ~3,800 schedule rows; the API's own cap, so a season is one read. */
const LIMIT = '50000';
/** The board's reads: the basketball board's (NBA_READ_TIMEOUT_MS), so a stalled API is a 503 page, not a hung one. */
const BOARD_TIMEOUT_MS = 8000;
/** The game page's read: retrieveFirstFinal's, so a stalled API costs a final page at most this before it renders without. */
const GAME_TIMEOUT_MS = 3000;
/** The game page's cache: under the route's one-hour hold for a final not ingested yet, so the next render can see its row. */
const GAME_TTL = 15 * 60;
/**
 * The whole lookup's deadline, the metadata read and the cache write included: retrieveRowsFrom's timeout bounds only
 * the fetch. Past it the read counts as failed (the board's 503, the game page's 5-minute hold), never as a hang.
 */
const BOARD_DEADLINE_MS = 10_000;
const GAME_DEADLINE_MS = 4000;

export function withDeadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
    return readDeadline(p, ms, () => new Error(`${what} took over ${ms} ms`));
}

const GEI_COLUMNS = 'game_id,season,gei,lead_changes,max_swing_pts,completed,gei_rank,gei_pct,gei_n';
const SCHEDULE_COLUMNS: Record<FootballBoardLeague, string> = {
    cfb: 'game_id,start_date,season_type_id,home_id,home_team,home_abbreviation,home_points,away_id,away_team,away_abbreviation,away_points,notes',
    nfl: 'game_id,start_date,season_type_id,home_id,home_team,home_abbreviation,home_points,away_id,away_team,away_abbreviation,away_points',
};

/** The football schedule's columns (cfb.schedule / nfl.espn_schedule); `notes` is college only (a bowl's name). */
export interface FootballScheduleRow {
    game_id: number;
    /** ISO UTC kickoff, e.g. 2025-09-07T00:20Z */
    start_date: string | null;
    /** 2 regular season, 3 postseason (ESPN) */
    season_type_id: number | null;
    home_id: number | null;
    home_team: string | null;
    home_abbreviation: string | null;
    home_points: number | null;
    away_id: number | null;
    away_team: string | null;
    away_abbreviation: string | null;
    away_points: number | null;
    notes?: string | null;
}

const EASTERN = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The kickoff's US Eastern day (YYYY-MM-DD): a night game listed after midnight UTC belongs to the day it was played. */
export function easternDay(iso: string | null | undefined): string | null {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : EASTERN.format(new Date(t));
}

/** A football schedule row as the board's row (utils/bestGames.ts joins on `id`). */
export function asBoardRow(r: FootballScheduleRow): BestGameScheduleRow {
    return {
        id: r.game_id, game_date: easternDay(r.start_date), season_type: r.season_type_id,
        home_id: r.home_id, home_display_name: r.home_team, home_abbreviation: r.home_abbreviation, home_score: r.home_points,
        away_id: r.away_id, away_display_name: r.away_team, away_abbreviation: r.away_abbreviation, away_score: r.away_points,
        notes_headline: r.notes ?? null,
    };
}

async function read<T>(league: FootballBoardLeague, table: string, query: Record<string, string>): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(leagueSource(league), table, { ...query, limit: LIMIT }, TTL, true, BOARD_TIMEOUT_MS);
    if (rows.length >= Number(LIMIT)) throw new Error(`${table} reached the ${LIMIT}-row cap: the read is truncated`);
    return rows;
}

/** The season's completed games with a GEI, and its schedule as the board's rows (one cached read each). */
export async function retrieveFootballBestGamesSeason(league: FootballBoardLeague, season: number): Promise<{ excitement: GameExcitementRow[]; schedule: BestGameScheduleRow[] }> {
    const [excitement, schedule] = await withDeadline(Promise.all([
        read<GameExcitementRow>(league, 'game_excitement', { season: String(season), completed: 'true', select: GEI_COLUMNS }),
        read<FootballScheduleRow>(league, LEAGUES[league].scheduleTable, { season: String(season), select: SCHEDULE_COLUMNS[league] }),
    ]), BOARD_DEADLINE_MS, `the ${league} ${season} board`);
    return { excitement, schedule: schedule.map(asBoardRow) };
}

/**
 * One game's row (the game page's lead changes, biggest swing and season rank beside the GEI): null when the table has no
 * row for it. Strict, so a failed read throws and the caller can tell it from a game not ingested yet.
 */
export async function retrieveGameExcitement(league: FootballBoardLeague, gameId: string | number): Promise<GameExcitementRow | null> {
    const rows = await withDeadline(
        retrieveRowsFrom<GameExcitementRow>(leagueSource(league), 'game_excitement', { game_id: String(gameId), select: GEI_COLUMNS, limit: '2' }, GAME_TTL, true, GAME_TIMEOUT_MS),
        GAME_DEADLINE_MS, `the ${league} game_excitement read for ${gameId}`);
    if (!rows.length) return null;
    // A second match is ambiguous. Use the route's short failure hold
    // instead of caching an arbitrary game's metrics for a year.
    if (rows.length !== 1 || String(rows[0]?.game_id) !== String(gameId)) {
        throw new Error('Expected one matching football excitement row');
    }
    return rows[0];
}
