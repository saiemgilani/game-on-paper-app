/**
 * ACC-2026-0301 (TFD-12) and the NM-0784 follow-up, the 'cfb-ratings-shelf' panel on the CFB season team page: the ratings the
 * stack itself publishes for the team-season, one row each, with the basis it is computed on and how its rank moved from week to week.
 *
 * The rows are the team's row of `cfb/ratings`, one per team and season: the opponent-adjusted EPA per play and per drive, whole and
 * by side, with the table's own ranks. Its net per play is the summary row's `net_adj_epa`, the number the page's card shows.
 * The moves (`rankMoves`) are of `cfb/ratings_weekly`, whose last week comes before the postseason: a season's rank can sit outside its
 * weekly high and low, and the panel says so.
 * Without a ratings row the panel has the summary's one number. No SRS (no table serves one), no Elo (the schedule rows' is not the
 * stack's own), and no special teams (`adj_st_epa` has no rank and sums three units).
 */
import type { SDVTeamSummary } from '../resources/sdv';
import { numberOrNull } from './misc';
import { RATING_WEEK_COLUMNS } from './ratingTrajectory';

export interface RatingRow {
    label: string;
    value: number;
    /** the producer's rank, 1 best; null when it published none */
    rank: number | null;
    /** one line on what the number is */
    basis: string;
    /** how its weekly rank moved; null without a ranked week */
    moves: RankMoves | null;
}
export interface RankMoves {
    /** places gained with its latest counted game (below zero, lost); null without a rank before it */
    change: number | null;
    /** the best and worst weekly rank from RANK_MIN_GAMES games on, each in the first week it was reached; null before then */
    high: { rank: number; week: number } | null; low: { rank: number; week: number } | null;
}

/** the label, the value's and the rank's columns in `cfb/ratings`, and the basis */
const RATINGS = [
    ['Net Adj EPA/Play', 'adj_net', 'net_rank', 'Offense minus defense per play, accounting for quality of opponent, home-field advantage and garbage time; FBS vs FBS games only.'],
    ['Off Adj EPA/Play', 'adj_off_epa', 'off_rank', 'The offensive half of the net number.'],
    ['Def Adj EPA/Play', 'adj_def_epa', 'def_rank', 'The defensive half. Lower is better.'],
    ['Net Adj EPA/Drive', 'fei_net', 'fei_net_rank', "Offense minus defense per drive: each drive's total EPA, accounting for opponent and home-field advantage."],
    ['Off Adj EPA/Drive', 'fei_off', 'fei_off_rank', 'The offensive half of the net number.'],
    ['Def Adj EPA/Drive', 'fei_def', 'fei_def_rank', 'The defensive half. Lower is better.'],
] as const;
export const TEAM_RATING_COLUMNS = ['season', 'team_id', ...RATINGS.flatMap(([, value, rank]) => [value, rank])];
export type TeamRatingRow = Record<string, number | string | null>;
/** The college weekly read: the rating chart's columns and the per-drive ranks. */
export const TEAM_RATING_WEEK_COLUMNS = [...RATING_WEEK_COLUMNS, 'fei_net_rank', 'fei_off_rank', 'fei_def_rank'];
export type TeamRatingWeek = { through_week: number } & Partial<Record<string, number | null>>;

/** The high and low start here: after one game a rating says little, and almost every good team's worst week would be its first. */
export const RANK_MIN_GAMES = 4;

/** One rank column over a team's weeks. The change is what its latest counted game did, as in the strip at the top of the team page (utils/teamPulse.ts pulseRating). */
export function rankMoves(weeks: readonly TeamRatingWeek[], column: string): RankMoves | null {
    const ranked = weeks.flatMap((w) => { const rank = numberOrNull(w[column]); return rank === null ? [] : [{ rank, week: w.through_week, games: numberOrNull(w.games) ?? 0 }]; }).sort((a, b) => a.week - b.week);
    const last = ranked.at(-1);
    if (!last) return null;
    const before = ranked.findLast((r) => r.games < last.games), full = ranked.filter((r) => r.games >= RANK_MIN_GAMES);
    const at = (better: (a: number, b: number) => boolean) => {
        const best = full.reduce<typeof last | null>((a, b) => (a === null || better(b.rank, a.rank) ? b : a), null);
        return best && { rank: best.rank, week: best.week };
    };
    return { change: before ? before.rank - last.rank : null, high: at((a, b) => a < b), low: at((a, b) => a > b) };
}

/**
 * The shelf's rows for `season`. retrieveTeamSummaries falls back to the season before on a failed or empty read, so a
 * row from another season is no rating for this one: no rows. A rating with no value has no row; no rows, no panel.
 */
export function ratingsShelfRows(summary: SDVTeamSummary | null | undefined, season: number, ratings?: TeamRatingRow | null, weeks: readonly TeamRatingWeek[] = []): RatingRow[] {
    if (ratings && Number(ratings.season) === season) {
        const rows = RATINGS.flatMap(([label, value, rank, basis]) => {
            const v = numberOrNull(ratings[value]);
            return v === null ? [] : [{ label, value: v, rank: numberOrNull(ratings[rank]), basis, moves: rankMoves(weeks, rank) }];
        });
        if (rows.length > 0) return rows;
    }
    if (!summary || Number(summary.season) !== season) return [];
    const net = numberOrNull(summary.net_adj_epa);
    if (net === null) return [];
    return [{ label: RATINGS[0][0], value: net, rank: numberOrNull(summary.net_adj_epa_rank), basis: RATINGS[0][3], moves: rankMoves(weeks, RATINGS[0][2]) }];
}
