/**
 * Expected beside actual on the player page ('bball-impact-factors', ACC-2026-0470): his Season impact (sdv-db player_impact's
 * `reml_rapm`) is a box-score expectation (`box_prior`) moved by what happened with him on the floor, so the two parts add up
 * to it on each end and net. The step is the one subtraction; every other number is the producer's.
 */
import type { CurrentImpactRow } from '../resources/currentImpact';
import type { PlayerImpactRow } from '../resources/playerImpact';
import { currentImpactPanel } from './currentImpact';
import { numberOrNull } from './misc';

type Trio = readonly [offense: number, defense: number, net: number];
export interface ExpectedLine { label: string; values: Trio }

const trio = (row: PlayerImpactRow, cols: readonly [string, string, string]): Trio | null => {
    const v = cols.map((c) => numberOrNull(row[c]));
    return v.every((x) => x !== null) ? (v as unknown as Trio) : null;
};

/** Expected, added by results, and the season rating they make; null for a season without both ratings (before 2006-07). */
export function expectedLines(rows: readonly PlayerImpactRow[] | null | undefined): ExpectedLine[] | null {
    const row = rows?.[0];
    const prior = row && trio(row, ['o_box_prior', 'd_box_prior', 'box_prior']);
    const rating = row && trio(row, ['o_reml_rapm', 'd_reml_rapm', 'reml_rapm']);
    if (!prior || !rating) return null;
    const added: Trio = [rating[0] - prior[0], rating[1] - prior[1], rating[2] - prior[2]];
    return [
        { label: 'Expected from the box score', values: prior },
        { label: 'Added by results on the floor', values: added },
        { label: 'Season impact', values: rating },
    ];
}

/**
 * How much of his latest Current impact is still its box-score starting estimate, in whole percent; null when the row doesn't
 * say, or when the Impact panel shows no Current impact for it (its own test, so the two never disagree).
 */
export function startingShare(rows: readonly CurrentImpactRow[] | null | undefined): { pct: number; asOf: string } | null {
    const shown = currentImpactPanel([], rows ?? [])?.current;
    const w = numberOrNull(rows?.[0]?.prior_weight);
    return shown && w !== null && w >= 0 && w <= 1 ? { pct: Math.round(100 * w), asOf: shown.asOf } : null;
}
