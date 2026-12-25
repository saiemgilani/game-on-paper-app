/**
 * Behind 'cfb-adjusted-breakdowns': the college football team-season page's Adjusted Breakdowns table, from the
 * producer's `cfb_adjusted_breakdowns` release (sdv-py `cfb_adjusted_breakdowns`, served as `adjusted_breakdowns`). One
 * row per team-season; for each breakdown and side the producer publishes `_raw`, `_adj` (null when the breakdown is
 * published raw), `_shrunk` (the display value), `_n` (plays) and `_rank` (on `_shrunk`, 1 = best for that side).
 *
 * The table shows `_shrunk` and its rank, and says which value it shrinks: "Adjusted" when adjusting each play for the
 * opponent made the breakdown more reliable (split-half, 2014-2023), "Raw" when it did not and the raw value is shrunk
 * instead. That tier is read from the row itself (a non-null `_adj`), so it follows the release, never a copy here.
 *
 * Behind 'nfl-team-breakdowns': the NFL team-season page's Team Breakdowns table, the same table on the NFL producer's
 * `nfl_adjusted_breakdowns` (sdv-py `nfl_adjusted_breakdowns`, served as nfl/adjusted_breakdowns; regular season, 1999
 * on). There, no breakdown passed the producer's bar for publishing it adjusted for opponents (split-half, 2014-2023), so
 * every `_adj` is null and each value is a raw one shrunk toward the league average: the NFL table is not called adjusted
 * and carries no tier marks.
 */
import type { League } from './league';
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
const BREAKDOWNS_FIRST_SEASON = 2004;

/** The last season whose ESPN play-by-play covers too few FBS games (67-90%) for the breakdowns to be as reliable. */
const BREAKDOWNS_LOW_COVERAGE_LAST_SEASON = 2007;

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

/**
 * The breakdowns and sides the NFL release publishes: the 17 whose split-half reliability on 2014-2023 regular seasons
 * passed. A pass includes sacks and a run includes scrambles; success is EPA above 0; an explosive play is a pass worth
 * at least 2.4 EPA or a run worth at least 1.8; a standard down is first down, second and under 8, third or fourth and
 * under 5 (sdv-py `nfl_adjusted_breakdowns`).
 */
const NFL_BREAKDOWNS: Breakdown[] = [
    { key: 'epa_all', label: 'EPA/Play', hover: 'EPA per play, every pass and run outside garbage time', format: 'num2', sides: BOTH },
    { key: 'epa_pass', label: 'Passing', hover: 'EPA per pass play, sacks included', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_rush', label: 'Rushing', hover: 'EPA per run play, scrambles included', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_early_down', label: 'Early Downs', hover: 'EPA per play on first and second down', format: 'num2', sides: BOTH, sub: true },
    { key: 'epa_standard_down', label: 'Standard Downs', hover: 'EPA per play on first down, second and under 8, and third or fourth and under 5', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_passing_down', label: 'Passing Downs', hover: 'EPA per play on second and 8 or more, and third or fourth and 5 or more', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_first_half', label: '1st Half', hover: 'EPA per play in the first half', format: 'num2', sides: ['off'], sub: true },
    { key: 'epa_q4', label: '4th Quarter', hover: 'EPA per play in the fourth quarter, outside garbage time', format: 'num2', sides: ['off'], sub: true },
    { key: 'success_all', label: 'Success Rate', hover: 'Share of plays worth more than 0 EPA', format: 'pct', sides: BOTH },
    { key: 'success_pass', label: 'Passing', hover: 'Success rate on pass plays, sacks included', format: 'pct', sides: ['off'], sub: true },
    { key: 'success_rush', label: 'Rushing', hover: 'Success rate on run plays, scrambles included', format: 'pct', sides: BOTH, sub: true },
    { key: 'success_late_down', label: 'Late Downs', hover: 'Success rate on third and fourth down', format: 'pct', sides: ['off'], sub: true },
    { key: 'explosive_rate', label: 'Explosive Play Rate', hover: 'Share of plays that are explosive: passes worth at least 2.4 EPA, runs at least 1.8', format: 'pct', sides: ['off'] },
];

/** The NFL release's first season (nflverse play-by-play starts there). */
const NFL_BREAKDOWNS_FIRST_SEASON = 1999;

/** The breakdowns a league's table draws, one row each. */
export const breakdownsOf = (league: League): Breakdown[] => (league === 'nfl' ? NFL_BREAKDOWNS : BREAKDOWNS);
/** The first season a league's release covers: no read before it. */
export const breakdownsFirstSeason = (league: League): number => (league === 'nfl' ? NFL_BREAKDOWNS_FIRST_SEASON : BREAKDOWNS_FIRST_SEASON);

/** One team-season row of `adjusted_breakdowns`: ids plus `<key>_<side>_<raw|adj|shrunk|n|rank>` numbers. */
export type BreakdownRow = Record<string, unknown> & { season?: number; team_id: string | number };

/** The columns `retrieveTeamAdjustedBreakdowns` asks for: the ones the league's table reads, with the raw values for 'cfb-breakdowns-raw'. */
export const breakdownColumns = (league: League, raw = false): string[] => [
    'season', 'team_id',
    ...breakdownsOf(league).flatMap((b) => b.sides.flatMap((s) => [...(raw ? ['raw'] : []), 'adj', 'shrunk', 'n', 'rank'].map((x) => `${b.key}_${s}_${x}`))),
];
export const BREAKDOWN_COLUMNS: string[] = breakdownColumns('cfb');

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

/** The value before adjusting or shrinking ('cfb-breakdowns-raw'), or null when the row was read without it. */
export const breakdownRaw = (row: BreakdownRow, key: string, side: Side): number | null => num(row[`${key}_${side}_raw`]);

/** Whether the row rates the team in anything the table shows (no rated cell: no table). */
export function hasBreakdowns(row: BreakdownRow | null | undefined, league: League = 'cfb'): boolean {
    return breakdownsOf(league).some((b) => b.sides.some((s) => breakdownCell(row, b.key, s) !== null));
}

export const TIER_HOVER: Record<Tier, string> = {
    adjusted: 'Adjusted for opponents, then shrunk toward the national average by sample size',
    raw: 'Raw (adjusting for opponents did not make this more reliable), shrunk toward the national average by sample size',
};
