/**
 * The league hub's "This week" ('bball-hub-trending', ACC-2026-0510): the results that beat the pregame projection by the
 * most, and the best individual games, over the seven days ending on the board's day. The projection is the pregame
 * card's own margin (resources/pregameProjection.ts servedPrior: the pros' rated prior, college's own column).
 */
import type { StandoutBoxRow } from '../basketball/hub';

export const TREND_DAYS = 7;
export const TREND_SIZE = 5;

export interface TrendScheduleRow {
    game_id: number | string; game_date: string;
    status_type_completed: boolean | null;
    home_id: number | string; home_abbreviation: string | null; away_abbreviation: string | null;
    home_score: number | null; away_score: number | null;
}
/** A game's projected home margin, in the pregame card's column. */
export interface TrendPriorRow { game_id: number | string; home_team_id: number | string; margin: number | null }
export type TrendBoxRow = StandoutBoxRow & { game_date: string };

export interface TrendResult {
    gameId: string;
    day: string;
    /** the team that did better than projected */
    team: string;
    opponent: string;
    home: boolean;
    score: number;
    opponentScore: number;
    /** that team's projected and real margins, and real minus projected (above 0) */
    projected: number;
    margin: number;
    beatBy: number;
}

/** The first day of the window ending on `day` (YYYY-MM-DD). */
export const trendStart = (day: string): string => new Date(Date.parse(`${day}T12:00:00Z`) - (TREND_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);

/** The finals furthest from their projection, furthest first; a game with no projection or no score is left out. */
export function trendResults(schedule: readonly TrendScheduleRow[], priors: readonly TrendPriorRow[], n = TREND_SIZE): TrendResult[] {
    const projected = new Map(priors.map((p) => [String(p.game_id), p]));
    return schedule.flatMap((g) => {
        const p = projected.get(String(g.game_id));
        // a side ESPN lists the other way round than the projection was built is no comparison
        if (g.status_type_completed !== true || g.home_score == null || g.away_score == null || p?.margin == null || String(p.home_team_id) !== String(g.home_id)) return [];
        const hs = Number(g.home_score), as = Number(g.away_score), exp = Number(p.margin);
        const diff = hs - as - exp;
        if (!Number.isFinite(diff) || diff === 0) return [];
        const home = diff > 0;
        const side = home ? 1 : -1;
        return [{
            gameId: String(g.game_id), day: g.game_date, home,
            team: (home ? g.home_abbreviation : g.away_abbreviation) ?? '', opponent: (home ? g.away_abbreviation : g.home_abbreviation) ?? '',
            score: home ? hs : as, opponentScore: home ? as : hs,
            projected: exp * side, margin: (hs - as) * side, beatBy: Math.abs(diff),
        }];
    }).sort((a, b) => b.beatBy - a.beatBy || b.day.localeCompare(a.day) || a.gameId.localeCompare(b.gameId)).slice(0, n);
}
