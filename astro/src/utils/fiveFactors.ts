import { isFeatureEnabled } from './features';
import type { League } from './league';
import type { MetricFormat } from './misc';
import { teamBoardLive } from './plus';

/**
 * The season team page's Five Factors table: one row per factor, read from
 * `team_summaries` as offense / defense / margin columns, each with the `_rank`
 * the producer publishes (ranks are already direction-aware: 1 is best). Cells
 * print through `formatMetricValue` in misc.ts.
 */
export interface FiveFactor {
    label: string;
    hover: string;
    /** what the three cells measure, shown beside the label */
    metric: string;
    off: string | null;
    def: string | null;
    margin: string | null;
    format: MetricFormat;
    /** a second measure of the family above it: indented, lighter label */
    sub?: boolean;
    /** a season value the Turnover Luck Plus board sells: dropped while that board is gated (turnoverLuckGated) */
    plus?: boolean;
}

export const FIVE_FACTORS: FiveFactor[] = [
    { label: 'Efficiency', metric: 'Success rate', hover: 'Success Rate (EPA > 0)', off: 'success_off', def: 'success_def', margin: 'success_margin', format: 'pct' },
    { label: 'Explosiveness', metric: 'Explosive play rate', hover: 'Explosive Play Rate', off: 'explosive_off', def: 'explosive_def', margin: 'explosive_margin', format: 'pct' },
    { label: 'Field Position', metric: 'Avg expected points based on drive start yardline', hover: 'Drive Start EP: expected points of each drive start, per drive', off: 'drive_start_ep_off', def: 'drive_start_ep_def', margin: 'drive_start_ep_margin', format: 'num2' },
    { label: 'Start (yds)', metric: 'Avg drive start yardline', hover: 'Average drive start yardline (Margin in yards)', off: 'start_position_off', def: 'start_position_def', margin: 'start_position_margin', format: 'yardline', sub: true },
    { label: 'Finishing Drives', metric: 'Points per scoring opp.', hover: 'Points per Scoring Opportunity', off: 'pts_per_opp_off', def: 'pts_per_opp_def', margin: 'pts_per_opp_margin', format: 'num2' },
    { label: 'Turnovers', metric: 'Giveaways or Takeaways per game', hover: 'Giveaways per Game (Offense) / Takeaways per Game (Defense)', off: 'turnovers_off', def: 'turnovers_def', margin: 'turnover_margin', format: 'num2' },
    { label: 'Expected', metric: 'Expected per game', hover: 'Expected giveaways (Offense) / takeaways (Defense) per game: fumbles 50/50, INTs at the national share of passes defensed', off: 'expected_turnovers_off', def: 'expected_turnovers_def', margin: 'expected_turnover_margin', format: 'num2', sub: true, plus: true },
    { label: 'Luck (pts)', metric: 'Points vs expected', hover: 'Turnover luck, points per game: 5 x (expected - actual giveaways) on Offense, 5 x (actual - expected takeaways) on Defense; positive = lucky', off: 'turnover_luck_off', def: 'turnover_luck_def', margin: 'turnover_luck', format: 'num2', sub: true, plus: true },
    { label: 'Havoc %', metric: 'Havoc rate', hover: 'Havoc Rate: sacks, INTs, fumbles, PBUs and TFLs per play (Offense allowed / Defense created; Margin = created - allowed)', off: 'havoc_off', def: 'havoc_def', margin: 'havoc_margin', format: 'pct', sub: true, },
    { label: 'Havoc EPA / Game', metric: 'EPA on havoc plays', hover: 'EPA per game on havoc plays (Offense lost / Defense inflicted)', off: 'havoc_EPAgame_off', def: 'havoc_EPAgame_def', margin: 'havoc_EPAgame_margin', format: 'num2', sub: true },
];

/**
 * Owner 2026-12-07: once 'gop-plus' is on, a season's expected turnovers and turnover luck are the Turnover Luck
 * board's, a Plus page, so the free table drops those rows for every viewer (the page is shared-cached). Only while
 * that league's board is live: with its flag off there is no board to sell, and the rows stay. Game pages keep the
 * per-game value.
 */
export function turnoverLuckGated(league: League, season: number, locals?: Parameters<typeof isFeatureEnabled>[1]): boolean {
    const on = (flag: string) => isFeatureEnabled(flag, locals);
    // the page's own season: a season the board does not cover keeps its rows, so the values are never shown nowhere
    return (league === 'cfb' || league === 'nfl') && on('gop-plus') && teamBoardLive('turnover-luck', season, on, league);
}

/** The table's rows for this viewer: every factor, less the Plus rows while the Turnover Luck board is gated. */
export function fiveFactorsFor(gated: boolean): FiveFactor[] {
    return gated ? FIVE_FACTORS.filter((f) => !f.plus) : FIVE_FACTORS;
}

/**
 * The value columns the table reads (15, or 9 while gated). Not their `_rank`s: `retrieveTeamSummaries`
 * appends `_rank` to every column it is handed, and a `_rank_rank` is a 400.
 */
export function fiveFactorColumns(gated = false): string[] {
    return fiveFactorsFor(gated).flatMap((f) => [f.off, f.def, f.margin]).filter((c): c is string => c !== null);
}
