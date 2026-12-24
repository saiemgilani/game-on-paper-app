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

export type FactorRow = Record<string, number | null>;
export const FACTOR_COLUMNS = ['off_poss', 'def_poss', ...PARTS.flatMap((p) => [p.off, p.def].flatMap((c) => [c, `${c}_pct`, `${c}_se`]))];

export interface FactorCell { value: number | null; pct: number | null; se: number | null }
export interface FactorLine { label: string; offense: FactorCell; defense: FactorCell }

/** The lines, Total last; null without a rating. */
export function factorLines(row: FactorRow | undefined): FactorLine[] | null {
    if (row?.o_rapm == null && row?.d_rapm == null) return null;
    const num = (k: string) => (row![k] == null ? null : Number(row![k]));
    const cell = (k: string): FactorCell => ({ value: num(k), pct: num(`${k}_pct`), se: num(`${k}_se`) });
    return PARTS.map((p) => ({ label: p.label, offense: cell(p.off), defense: cell(p.def) }));
}
