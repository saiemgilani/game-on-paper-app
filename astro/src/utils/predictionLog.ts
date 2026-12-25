/**
 * The prediction tracker's log by date ('bball-prediction-log', ACC-2026-0460): each day's record and average miss, and beside
 * them the market line's on the games that had one, so both are measured over the same games. Scored games only, as the
 * page's other tables (final, recorded before the start).
 */
import { isLeakFree, savedSpread, type PredictionRecord } from './predictionScores';

/** Picks that were right, of the games with a pick and a winner, and the mean absolute miss on the margin over all `games`. */
export interface LogLine { games: number; correct: number; decided: number; miss: number | null }
export interface LogRow {
    /** the Eastern day, YYYY-MM-DD; null for the season's row */
    day: string | null;
    all: LogLine;
    /** the games with a line: the projection's and the line's own */
    ours: LogLine;
    line: LogLine;
}

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

function lineOf(games: readonly { margin: number; diff: number }[]): LogLine {
    const decided = games.filter((g) => g.diff !== 0 && g.margin !== 0);
    return {
        games: games.length, decided: decided.length, correct: decided.filter((g) => g.margin > 0 === g.diff > 0).length,
        miss: games.length ? games.reduce((sum, g) => sum + Math.abs(g.margin - g.diff), 0) / games.length : null,
    };
}

/**
 * The season's row and one per day, newest first. A game's line is the one saved with its projection before the start, else
 * (a game recorded before lines were saved, or one ESPN did not price) `spreads`: game id -> the home spread (negative: home favoured).
 */
export function predictionLog(records: readonly PredictionRecord[], spreads: ReadonlyMap<string, number>): { season: LogRow; days: LogRow[] } {
    const games = records.filter((r) => r.final && isLeakFree(r)).map((r) => {
        const spread = savedSpread(r) ?? spreads.get(r.gameId);
        return { day: DAY.format(new Date(r.kickoff)), margin: r.margin, diff: r.final!.home - r.final!.away, line: spread === undefined ? null : 0 - spread };
    });
    const row = (day: string | null, of: typeof games): LogRow => {
        const lined = of.flatMap((g) => (g.line === null ? [] : [{ ...g, line: g.line }]));
        return { day, all: lineOf(of), ours: lineOf(lined), line: lineOf(lined.map((g) => ({ margin: g.line, diff: g.diff }))) };
    };
    const byDay = Map.groupBy(games, (g) => g.day);
    return { season: row(null, games), days: [...byDay.keys()].sort().reverse().map((d) => row(d, byDay.get(d)!)) };
}
