/**
 * Behind 'cfb-adjusted-breakdowns': the college football team-season page's Adjusted Breakdowns table, from the
 * producer's `cfb_adjusted_breakdowns` release (sdv-py `cfb_adjusted_breakdowns`, served as `adjusted_breakdowns`). One
 * row per team-season; for each breakdown and side the producer publishes `_raw`, `_adj` (null when the breakdown is
 * published raw), `_shrunk` (the display value), `_n` (plays) and `_rank` (on `_shrunk`, 1 = best for that side).
 *
 * The table shows `_shrunk` and its rank, and says which value it shrinks: "Adjusted" when adjusting each play for the
 * opponent made the breakdown more reliable (split-half, 2014-2023), "Raw" when it did not and the raw value is shrunk
 * instead. That tier is read from the row itself (a non-null `_adj`), so it follows the release, never a copy here.
 */
import type { MetricFormat } from './misc';

export type Side = 'off' | 'def';
export type Tier = 'adjusted' | 'raw';

export interface Breakdown {
    /** the release's column prefix, `<key>_<side>_shrunk` */
    key: string;
    label: string;
    hover: string;
    format: MetricFormat;
    /** the sides the producer publishes for it (a side whose reliability failed has no columns) */
    sides: readonly Side[];
    /** a split of the breakdown above it: indented, lighter label */
    sub?: boolean;
}

/** The release's first season. Reliability was checked on 2014-2023; 2004-2013 were published later on the same tiers. */
export const BREAKDOWNS_FIRST_SEASON = 2004;

/** The last season whose ESPN play-by-play covers too few FBS games (67-90%) for the breakdowns to be as reliable. */
export const BREAKDOWNS_LOW_COVERAGE_LAST_SEASON = 2007;

/** Whether the table marks a season as less reliable (2004-2007: low play-by-play coverage). */
export function isLowCoverageSeason(season: unknown): boolean {
    const s = Number(season);
    return Number.isInteger(s) && s >= BREAKDOWNS_FIRST_SEASON && s <= BREAKDOWNS_LOW_COVERAGE_LAST_SEASON;
}

export const LOW_COVERAGE_HOVER = 'Less reliable: play-by-play covers only 67-90% of FBS vs FBS games in 2004-2007, so '
    + 'many teams are rated on a partial season and adjusted against partial schedules.';

const BOTH: readonly Side[] = ['off', 'def'];

export const BREAKDOWNS: Breakdown[] = [
    { key: 'epa_all', label: 'EPA/Play', hover: 'EPA per play, every pass and rush outside garbage time', format: 'num2', sides: BOTH },
    { key: 'epa_pass', label: 'Passing', hover: 'EPA per pass play', format: 'num2', sides: BOTH, sub: true },
    { key: 'epa_rush', label: 'Rushing', hover: 'EPA per rush play', format: 'num2', sides: BOTH, sub: true },
    { key: 'epa_early_down', label: 'Early Downs', hover: 'EPA per play on first and second down', format: 'num2', sides: BOTH, sub: true },
    { key: 'epa_standard_down', label: 'Standard Downs', hover: 'EPA per play on standard downs', format: 'num2', sides: BOTH, sub: true },
    { key: 'epa_passing_down', label: 'Passing Downs', hover: 'EPA per play on passing downs', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_first_half', label: '1st Half', hover: 'EPA per play in the first half', format: 'num2', sides: BOTH, sub: true },
    { key: 'epa_q1', label: '1st Quarter', hover: 'EPA per play in the first quarter', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_q2', label: '2nd Quarter', hover: 'EPA per play in the second quarter', format: 'num2', sides: BOTH, sub: true },
    { key: 'success_all', label: 'Success Rate', hover: 'Share of plays that are successful by EPA', format: 'pct', sides: BOTH },
    { key: 'success_pass', label: 'Passing', hover: 'Success rate on pass plays', format: 'pct', sides: BOTH, sub: true },
    { key: 'success_rush', label: 'Rushing', hover: 'Success rate on rush plays', format: 'pct', sides: BOTH, sub: true },
    { key: 'success_late_down', label: 'Late Downs', hover: 'Success rate on third and fourth down', format: 'pct', sides: BOTH, sub: true },
    { key: 'explosive_rate', label: 'Explosive Play Rate', hover: 'Share of plays that are explosive by EPA', format: 'pct', sides: ['off'] },
    { key: 'iso_ppp', label: 'EPA/Success', hover: 'EPA per successful play (how big the successes are)', format: 'num2', sides: ['def'] },
];

/** One team-season row of `adjusted_breakdowns`: ids plus `<key>_<side>_<raw|adj|shrunk|n|rank>` numbers. */
export type BreakdownRow = Record<string, unknown> & { season?: number; team_id: string | number };

/** The columns `retrieveTeamAdjustedBreakdowns` asks for: the ones the table reads. */
export const BREAKDOWN_COLUMNS: string[] = [
    'season', 'team_id',
    ...BREAKDOWNS.flatMap((b) => b.sides.flatMap((s) => ['adj', 'shrunk', 'n', 'rank'].map((x) => `${b.key}_${s}_${x}`))),
];

export interface BreakdownCell {
    value: number;
    rank: number | null;
    plays: number | null;
    tier: Tier;
    /** The opponent-adjusted value before shrinking (null for a raw cell), shown on the A cell's hover. */
    adj: number | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The displayed cell for one breakdown and side, or null when the team is not rated in it. */
export function breakdownCell(row: BreakdownRow | null | undefined, key: string, side: Side): BreakdownCell | null {
    if (!row) return null;
    const p = `${key}_${side}`;
    const value = num(row[`${p}_shrunk`]);
    if (value === null) return null;
    const adj = num(row[`${p}_adj`]);
    return { value, rank: num(row[`${p}_rank`]), plays: num(row[`${p}_n`]), tier: adj === null ? 'raw' : 'adjusted', adj };
}

/** Whether the row rates the team in anything the table shows (no rated cell: no table). */
export function hasBreakdowns(row: BreakdownRow | null | undefined): boolean {
    return BREAKDOWNS.some((b) => b.sides.some((s) => breakdownCell(row, b.key, s) !== null));
}

export const TIER_HOVER: Record<Tier, string> = {
    adjusted: 'Adjusted for opponents, then shrunk toward the national average by sample size',
    raw: 'Raw (adjusting for opponents did not make this more reliable), shrunk toward the national average by sample size',
};
