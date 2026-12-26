/**
 * ACC-2026-0301 (TFD-12) and the NM-0784 follow-up, the 'cfb-ratings-shelf' panel on the CFB season team page: the ratings the
 * stack itself publishes for the team-season, one row each, with the basis it is computed on. Nothing is computed here.
 *
 * The rows are the team's row of `cfb/ratings`, one per team and season: the opponent-adjusted EPA per play and per drive, whole and
 * by side, with the table's own ranks. Its net per play is the summary row's `net_adj_epa`, the number the page's card shows.
 * `cfb/ratings_weekly` is not read for this: its last week is the rating before the season's final games, so it disagrees with that card.
 * Without a ratings row the panel has the summary's one number. No SRS (no table serves one), no Elo (the schedule rows' is not the
 * stack's own), and no special teams (`adj_st_epa` has no rank and sums three units).
 */
import type { SDVTeamSummary } from '../resources/sdv';
import { numberOrNull } from './misc';

export interface RatingRow {
    label: string;
    value: number;
    /** the producer's rank, 1 best; null when it published none */
    rank: number | null;
    /** one line on what the number is */
    basis: string;
}

/** the label, the value's and the rank's columns in `cfb/ratings`, and the basis */
const RATINGS = [
    ['Net Adj EPA/Play', 'adj_net', 'net_rank', 'Offense minus defense per play, accounting for quality of opponent, home-field advantage and garbage time; FBS vs FBS games only.'],
    ['Off Adj EPA/Play', 'adj_off_epa', 'off_rank', 'The offense alone, on the same basis.'],
    ['Def Adj EPA/Play', 'adj_def_epa', 'def_rank', 'What the defense allows, on the same basis. Lower is better.'],
    ['Net Adj EPA/Drive', 'fei_net', 'fei_net_rank', "Offense minus defense per drive: each drive's total EPA, accounting for opponent and home-field advantage."],
    ['Off Adj EPA/Drive', 'fei_off', 'fei_off_rank', 'The offense alone, per drive.'],
    ['Def Adj EPA/Drive', 'fei_def', 'fei_def_rank', 'What the defense allows per drive. Lower is better.'],
] as const;
export const TEAM_RATING_COLUMNS = ['season', 'team_id', ...RATINGS.flatMap(([, value, rank]) => [value, rank])];
export type TeamRatingRow = Record<string, number | string | null>;

/**
 * The shelf's rows for `season`. retrieveTeamSummaries falls back to the season before on a failed or empty read, so a
 * row from another season is no rating for this one: no rows. A rating with no value has no row; no rows, no panel.
 */
export function ratingsShelfRows(summary: SDVTeamSummary | null | undefined, season: number, ratings?: TeamRatingRow | null): RatingRow[] {
    if (ratings && Number(ratings.season) === season) {
        const rows = RATINGS.flatMap(([label, value, rank, basis]) => {
            const v = numberOrNull(ratings[value]);
            return v === null ? [] : [{ label, value: v, rank: numberOrNull(ratings[rank]), basis }];
        });
        if (rows.length > 0) return rows;
    }
    if (!summary || Number(summary.season) !== season) return [];
    const net = numberOrNull(summary.net_adj_epa);
    if (net === null) return [];
    return [{ label: RATINGS[0][0], value: net, rank: numberOrNull(summary.net_adj_epa_rank), basis: RATINGS[0][3] }];
}
