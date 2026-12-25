/**
 * The parts of a player's RAPM ('bball-impact-factors', ACC-2026-0470): Dean Oliver's four factors and a remainder on each end, as
 * sdv-db's player_factor_rapm publishes them. The parts of an end add up to it, and higher is better on both.
 */
const PARTS = [
    { label: 'Shooting', off: 'o_efg_rapm', def: 'd_efg_rapm' },
    { label: 'Turnovers', off: 'o_tov_rapm', def: 'd_tov_rapm' },
    { label: 'Rebounding', off: 'o_orb_rapm', def: 'd_drb_rapm' },
    { label: 'Free throws', off: 'o_ftr_rapm', def: 'd_ftr_rapm' },
    { label: 'Other', off: 'o_other_rapm', def: 'd_other_rapm' },
    { label: 'Total', off: 'o_rapm', def: 'd_rapm' },
] as const;

/** The same rating split a second way, by whether the possession was in transition: these three also add up to each end. */
const TRANSITION = [
    { label: 'How often in transition', off: 'o_trans_freq_rapm', def: 'd_trans_freq_rapm' },
    { label: 'Scoring in transition', off: 'o_trans_pts_rapm', def: 'd_trans_pts_rapm' },
    { label: 'Scoring the rest of the time', off: 'o_nontrans_pts_rapm', def: 'd_nontrans_pts_rapm' },
    { label: 'Total', off: 'o_rapm', def: 'd_rapm' },
] as const;

/** Parts too noisy to shade by percentile: the few possessions the factors miss, and scoring in transition, which hardly repeats from year to year. */
export const UNSHADED: ReadonlySet<string> = new Set(['Other', 'Scoring in transition']);

export type FactorRow = Record<string, number | null>;

export interface FactorCell { value: number | null; pct: number | null; se: number | null }
export interface FactorLine { label: string; offense: FactorCell; defense: FactorCell }

/** `transition` is null when the season's row has no split: a season without the possession flag, or a table built before the columns. */
export interface ImpactParts { factors: FactorLine[]; transition: { lines: FactorLine[]; ptsIn: number | null; ptsOut: number | null } | null }

const numIn = (row: FactorRow) => (k: string) => (row[k] == null ? null : Number(row[k]));
const linesOf = (row: FactorRow, parts: readonly { label: string; off: string; def: string }[]): FactorLine[] => {
    const num = numIn(row);
    const cell = (k: string): FactorCell => ({ value: num(k), pct: num(`${k}_pct`), se: num(`${k}_se`) });
    return parts.map((p) => ({ label: p.label, offense: cell(p.off), defense: cell(p.def) }));
};

/** Both splits, Total last in each; null without a rating. */
export function impactParts(row: FactorRow | undefined): ImpactParts | null {
    if (!row || (row.o_rapm == null && row.d_rapm == null)) return null;
    const num = numIn(row);
    const split = TRANSITION.slice(0, -1).every((p) => num(p.off) !== null && num(p.def) !== null);
    return {
        factors: linesOf(row, PARTS),
        transition: split ? { lines: linesOf(row, TRANSITION), ptsIn: num('pts_per_trans_poss'), ptsOut: num('pts_per_nontrans_poss') } : null,
    };
}
