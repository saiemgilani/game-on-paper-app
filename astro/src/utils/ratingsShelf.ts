/**
 * ACC-2026-0301 (TFD-12), the 'cfb-ratings-shelf' panel on the CFB season team page: the ratings the stack itself
 * publishes for the team-season, one row each, with the basis it is computed on. Only ratings the Data API already
 * serves and the page already reads; nothing is computed here. Today that is one rating, Net Adj EPA/Play from the
 * team's team_summaries row (the TeamCard's read): no table serves an SRS, and the schedule rows' Elo is not the
 * stack's own, so neither has a row. A rating that gains a source adds a row here.
 */
import type { SDVTeamSummary } from '../resources/sdv';
import { numberOrNull } from './misc';

export interface RatingRow {
    label: string;
    value: number;
    /** the producer's rank, 1 best; null when it published none */
    rank: number | null;
    /** the `_rank` column `rank` is from: the key of its tie set (formatRank's `ties`) */
    rankColumn: string;
    /** one line on what the number is */
    basis: string;
}

/**
 * The shelf's rows for `season`. retrieveTeamSummaries falls back to the season before on a failed or empty read, so a
 * row from another season is no rating for this one: no rows. A rating with no value has no row; no rows, no panel.
 */
export function ratingsShelfRows(summary: SDVTeamSummary | null | undefined, season: number): RatingRow[] {
    if (!summary || Number(summary.season) !== season) return [];
    const net = numberOrNull(summary.net_adj_epa);
    if (net === null) return [];
    return [{
        label: 'Net Adj EPA/Play',
        value: net,
        rank: numberOrNull(summary.net_adj_epa_rank),
        rankColumn: 'net_adj_epa_rank',
        basis: 'Offense minus defense per play, accounting for quality of opponent, home-field advantage and garbage time; FBS vs FBS games only.',
    }];
}
