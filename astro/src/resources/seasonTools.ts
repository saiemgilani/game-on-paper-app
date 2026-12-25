/**
 * The Data API reads behind the win totals, win path, schedule strength, roster continuity, conference comparison, field matchup and yards
 * ('cfb-win-totals', 'cfb-win-path', 'cfb-schedule-strength', 'cfb-roster-continuity', 'cfb-conference-compare', 'cfb-field-matchup',
 * 'cfb-yards-projections').
 * Whole tables at one URL each (resources/playerScores.ts readSeason: strict, timed, held a day), so every view shares them.
 */
import { scheduleNames, type CompareGameRow } from '../utils/conferenceCompare';
import { LADDER_FIRST_SEASON } from '../utils/conferenceLadder';
import { METRIC_YEAR } from '../utils/constants';
import type { DepthRows } from '../utils/depthChart';
import type { TeamWeek } from '../utils/movers';
import { CONTINUITY_FIRST_SEASON, type ContinuityPortalRow, type ContinuityReturningRow, type ContinuityTables, type ContinuityTeamRow } from '../utils/rosterContinuity';
import type { StrengthTeamRow } from '../utils/scheduleStrength';
import type { PaperShareRow } from '../utils/winPath';
import { YARDS_MIN_GAMES, type YardsGameRow, type YardsLineRow, type YardsLines, type YardsRatingRow } from '../utils/yardsProjection';
import { retrieveDepthRows } from './depthChart';
import { readSeason, retrieveRoomRows, retrieveTeamWeeks } from './playerScores';
import { retrieveSeasonSchedule, type SeasonScheduleRow } from './whatIf';

export interface ForecastRead { games: SeasonScheduleRow[]; weeks: TeamWeek[]; before: TeamWeek[]; names: StrengthTeamRow[] }
/** resources/whatIf.ts retrieveWeeklyRatings reads the same URL. */
const retrieveNames = (season: number) => readSeason<StrengthTeamRow>('team_summaries', season, 'team_id,pos_team,conference');

/** A season's schedule and weekly ratings, and last season's ratings. Null before the season has teams. */
export async function retrieveForecast(season: number): Promise<ForecastRead | null> {
    const [games, weeks, before, names] = await Promise.all([retrieveSeasonSchedule(season), retrieveTeamWeeks(season), retrieveTeamWeeks(season - 1), retrieveNames(season)]);
    if (!names.length && !weeks.length) return null;
    if (!names.length || !weeks.length || !games.length || !before.length) throw new Error(`a table beside the ${season} ratings answered without rows`);
    return { games, weeks, before, names };
}
export const retrievePaperShares = (season: number): Promise<PaperShareRow[]> => readSeason<PaperShareRow>('paper_index_games', season, 'game_id,team_id,paper_share');

export async function retrieveStrength(season: number): Promise<Omit<ForecastRead, 'before'> | null> {
    const [games, weeks, names] = await Promise.all([retrieveSeasonSchedule(season), retrieveTeamWeeks(season), retrieveNames(season)]);
    if (!names.length && !weeks.length) return null;
    if (!names.length || !weeks.length || !games.length) throw new Error(`a table beside the ${season} ratings answered without rows`);
    return { games, weeks, names };
}

/** Every season at once: about 1,700 teams, and 4,000 rows from each of the roster tables. */
export async function retrieveContinuity(): Promise<ContinuityTables> {
    const from = (season: number) => ({ season__gte: String(season) });
    const [teams, returning, portal] = await Promise.all([
        readSeason<ContinuityTeamRow>('team_summaries', null, 'season,team_id,pos_team,conference,net_adj_epa', { ...from(CONTINUITY_FIRST_SEASON - 1), division: 'fbs' }),
        readSeason<ContinuityReturningRow & { is_estimated?: boolean | null }>('returning_production', null, 'season,team_id,off_returning,def_returning,is_estimated', from(CONTINUITY_FIRST_SEASON)),
        readSeason<ContinuityPortalRow>('team_portal', null, 'season,team_id,portal_share', from(CONTINUITY_FIRST_SEASON)),
    ]);
    if (!teams.length || !returning.length || !portal.length) throw new Error('a roster table answered without rows');
    // python/tools/fit_roster_continuity.py leaves estimated rows out, so the page does too
    return { teams, returning: returning.filter((r) => !r.is_estimated), portal };
}

const GAME = 'game_id,season,start_date,completed,home_id,home_conference,home_points,away_id,away_conference,away_points';
const BOTH_FBS = { home_division: 'fbs', away_division: 'fbs' };
/** Every FBS game of `season`, and every game two conferences have played each other since the hub's first season. */
export async function retrieveConferenceGames(season: number, a: string, b: string): Promise<{ season: CompareGameRow[]; between: CompareGameRow[] }> {
    const pairs = scheduleNames(a).flatMap((x) => scheduleNames(b).flatMap((y) => [[x, y], [y, x]]));
    const [games, ...between] = await Promise.all([
        readSeason<CompareGameRow>('schedule', season, GAME, BOTH_FBS),
        ...pairs.map(([home, away]) => readSeason<CompareGameRow>('schedule', null, GAME, { ...BOTH_FBS, home_conference: home, away_conference: away, season__gte: String(LADDER_FIRST_SEASON) })),
    ]);
    if (!games.length) throw new Error(`the ${season} schedule answered without rows`);
    return { season: games, between: between.flat() };
}

/** The rooms' five tables and the two teams' depth charts. Null when the season has no players yet. */
export async function retrieveField(season: number, a: string, b: string): Promise<{ rooms: NonNullable<Awaited<ReturnType<typeof retrieveRoomRows>>>; depth: [DepthRows, DepthRows] } | null> {
    const [rooms, first, second] = await Promise.all([retrieveRoomRows(season), retrieveDepthRows(season, a, false), retrieveDepthRows(season, b, false)]);
    if (!rooms) return null;
    if (season < METRIC_YEAR && (!first.starts.length || !second.starts.length)) throw new Error(`the ${season} starters answered without rows`);
    return { rooms, depth: [first, second] };
}

type BoxRow = Pick<YardsLineRow, 'game_id' | 'team_id' | 'athlete_id' | 'athlete_name'> & Record<string, string | number | null>;
/** Every player's lines in one box score category. The table keeps ESPN's column names, and attempts only as "20/31". */
async function retrieveLines(season: number, category: keyof YardsLines, volume: string, yards: string): Promise<YardsLineRow[]> {
    const rows = await readSeason<BoxRow>('player_box', season, `game_id,team_id,athlete_id,athlete_name,${volume},${yards}`, { category });
    return rows.map((r) => ({
        game_id: r.game_id, team_id: r.team_id, athlete_id: r.athlete_id, athlete_name: r.athlete_name,
        volume: Number(String(r[volume] ?? '').split('/').at(-1)) || 0, yards: Number(r[yards]) || 0,
    }));
}
/** A season's schedule, weekly ratings and box scores. Null in a new season until all of them are in. */
export async function retrieveYards(season: number): Promise<{ games: YardsGameRow[]; weeks: YardsRatingRow[]; lines: YardsLines } | null> {
    const [games, weeks, passing, rushing, receiving] = await Promise.all([
        retrieveSeasonSchedule(season), retrieveTeamWeeks(season),
        retrieveLines(season, 'passing', 'completions/passingAttempts', 'passingYards'),
        retrieveLines(season, 'rushing', 'rushingAttempts', 'rushingYards'),
        retrieveLines(season, 'receiving', 'receptions', 'receivingYards'),
    ]);
    const tables = [weeks, passing, rushing, receiving];
    // a new season's tables arrive over its first weeks
    if (season === METRIC_YEAR && tables.some((t) => !t.length) && !games.some((g) => g.completed && Number(g.week) > YARDS_MIN_GAMES)) return null;
    if (!games.length || tables.some((t) => !t.length)) throw new Error(`a table beside the ${season} box scores answered without rows`);
    return { games, weeks, lines: { passing, rushing, receiving } };
}
