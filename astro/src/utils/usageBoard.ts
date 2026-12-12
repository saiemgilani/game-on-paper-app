/**
 * USAGE-LB, 'usage-leaderboard': the season Usage board (/year/[year]/players/usage and the NFL twin), a player category
 * beside Passing, Rushing and Receiving. Its rows are sdv-py's season usage table (`usage_players`, one row per player and
 * team): how much of his team's offense ran through him. Pure, so vitest runs it.
 */
export const USAGE = 'usage';

/** The board's columns, in table order; each sorts the board (descending). `pct` columns are shares of 0-1. */
export const USAGE_METRICS: Record<string, { title: string; pct?: boolean; decimals?: number }> = {
    touch_share: { title: 'Touch Share', pct: true },
    target_share: { title: 'Target Share', pct: true },
    first_down_share: { title: '1st Down Share', pct: true },
    opportunities: { title: 'Opps' },
    touches: { title: 'Touches' },
    rz_touches: { title: 'RZ Touches' },
    epa_per_opportunity: { title: 'EPA/Opp', decimals: 2 },
    success_rate: { title: 'Success', pct: true },
};
export const USAGE_DEFAULT_SORT = 'touch_share';
// before 2005 the table credits a target only on a catch (CFB 2004, NFL 2002-04: targets equal receptions, success 80%+),
// so target share, opportunities and success are wrong there: those seasons have no board
export const USAGE_FIRST_SEASON = 2005;
export const usageSort = (asked: string | null | undefined) => (asked && Object.hasOwn(USAGE_METRICS, asked) ? asked : USAGE_DEFAULT_SORT);

// shortcut: a fixed season floor, so an early-season board is thin; scale it per team-game if that matters
export const USAGE_MIN_OPPORTUNITIES = 30;
export const USAGE_MINIMUM_LABEL = `min. ${USAGE_MIN_OPPORTUNITIES} opportunities (carries plus targets)`;

/** A cell's text: shares as percents to one decimal, counts as integers, a missing value blank. */
export function formatUsage(key: string, v: unknown): string {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (!Number.isFinite(n)) return '';
    const m = USAGE_METRICS[key];
    if (m?.pct) return `${(n * 100).toFixed(1)}%`;
    return m?.decimals ? n.toFixed(m.decimals) : String(Math.round(n));
}

export interface UsageRow {
    season: number; pos_team_id: number | string; pos_team: string; player_id: string | number; player_name: string;
    position_group: string | null; games: number | null; [k: string]: unknown;
}
export const USAGE_COLUMNS = ['season', 'pos_team_id', 'pos_team', 'player_id', 'player_name', 'position_group', 'games', ...Object.keys(USAGE_METRICS)] as const;
