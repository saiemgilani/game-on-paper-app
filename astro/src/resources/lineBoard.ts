/** The Data API reads behind our lines beside the market's (/lines, 'cfb-line-board') and records against the spread (/against-the-spread, 'cfb-betting-record'). */
import { BET_FIRST_SEASON, BET_GAME_COLUMNS, type BetGameRow } from '../utils/bettingRecord';
import { BOOK_LINE_COLUMNS, BOWL_LINES_FIRST_SEASON, bowlRows, type BookLineRow, type BowlScheduleRow } from '../utils/bowlLines';
import { COACH_SCHEDULE_COLUMNS, STINT_COLUMNS, type CoachScheduleRow, type StintRow } from '../utils/headCoaches';
import { LINE_GAME_COLUMNS, LINE_RATING_COLUMNS, type LineGameRow, type LineRatingRow, type LineScoreRow, type LineTables } from '../utils/lineBoard';
import { COACH_SPANS, retrieveScheduleSpan } from './headCoaches';
import { readSeason } from './playerScores';

/** Every sportsbook's spread and total on the bowls of one season, or of all that name their teams (`season` null). */
const retrieveBowlBooks = async (season: number | null): Promise<BookLineRow[]> => {
    if (season !== null && season < BOWL_LINES_FIRST_SEASON) return [];
    const read = (market_type: string) => readSeason<BookLineRow>('betting_lines', season, BOOK_LINE_COLUMNS, { season_type: 'postseason', market_type, ...(season === null && { season__gte: String(BOWL_LINES_FIRST_SEASON) }) });
    return (await Promise.all([read('spread'), read('total')])).flat();
};
const LINE_SCHEDULE_COLUMNS = ['game_id', 'season', 'season_type', 'start_date', 'completed', 'neutral_site', ...['home', 'away'].flatMap((s) => [`${s}_id`, `${s}_team`, `${s}_division`, `${s}_points`])].join(',');

/** Null: the season has no lines yet. */
export async function retrieveLineTables(season: number): Promise<LineTables | null> {
    const both = [season, season - 1];
    const [games, [ratings, lastRatings], [scores, lastScores], books] = await Promise.all([
        readSeason<LineGameRow>('matchup_line', season, LINE_GAME_COLUMNS),
        Promise.all(both.map((s) => readSeason<LineRatingRow>('ratings_weekly', s, LINE_RATING_COLUMNS))),
        Promise.all(both.map((s) => readSeason<LineScoreRow & BowlScheduleRow>('schedule', s, LINE_SCHEDULE_COLUMNS, { home_division: 'fbs', away_division: 'fbs' }))),
        retrieveBowlBooks(season),
    ]);
    if (!games.length) return null;
    // every number leans on last season; before the first game this season has no ratings
    if (!lastRatings.length || !lastScores.length) throw new Error(`a ${season - 1} table answered without rows`);
    if (!scores.length || (!ratings.length && games.some((g) => g.home_points !== null && g.week !== 1))) throw new Error(`a ${season} table answered without rows`);
    return { games: [...games, ...bowlRows(games, scores, books)], ratings, lastRatings, scores, lastScores };
}

/** One season, or every one with a line (`season` null). `stints` only for the coaches. Null: the season has no lines yet. */
export async function retrieveBetTables(season: number | null, coaches: boolean): Promise<{ games: BetGameRow[]; schedule: CoachScheduleRow[]; stints: StintRow[] } | null> {
    const [games, schedule, books, stints] = await Promise.all([
        readSeason<BetGameRow>('matchup_line', season, BET_GAME_COLUMNS, season === null ? { season__gte: String(BET_FIRST_SEASON) } : {}),
        season === null
            ? Promise.all(COACH_SPANS.filter(([, to]) => to >= BET_FIRST_SEASON).map(retrieveScheduleSpan)).then((s) => s.flat())
            : readSeason<CoachScheduleRow>('schedule', season, COACH_SCHEDULE_COLUMNS, { fbs_participant: 'true', completed: 'true' }),
        retrieveBowlBooks(season),
        coaches ? readSeason<StintRow>('head_coach_stints', null, STINT_COLUMNS) : [],
    ]);
    if (!games.length) return null;
    if (!schedule.length && games.some((g) => g.home_points !== null)) throw new Error('the schedule answered without rows');
    if (coaches && !stints.length) throw new Error('the head coaches answered without rows');
    return { games: [...games, ...bowlRows(games, schedule, books)], schedule, stints };
}
