// The football game page's GEI extras ('football-best-games', ACC-2026-0363): sdv-db's game_excitement row for a final
// game, shaped for the WP chart's line (WinProbabilityChart.svelte, WinProbabilityHead.astro). Every number is sdv-py's.
import type { GameExcitementRow } from '../resources/bestGames';

export interface GeiExtras {
    leadChanges: number | null;
    /** the largest single-play home WP change, in percentage points */
    maxSwingPts: number | null;
    /** the game's place among the season's completed games, and how many there are; null for a game the producer left open */
    rank: number | null;
    n: number | null;
    /** the season's board (null: no link) */
    boardHref: string | null;
}

/**
 * The extras for a completed row; null when there is no row or the producer did not count the game as completed.
 * The rank links to `boardPath` for the row's own season.
 */
export function geiExtrasOf(row: GameExcitementRow | null, boardPath: string | null): GeiExtras | null {
    if (!row || row.completed !== true) return null;
    const boardHref = row.gei_rank != null && boardPath && row.season != null ? `${boardPath}?season=${row.season}` : null;
    return { leadChanges: row.lead_changes, maxSwingPts: row.max_swing_pts, rank: row.gei_rank, n: row.gei_n, boardHref };
}

/** The words the extras add to the line, for the CLS placeholder that repeats the chart's line invisibly. */
export function geiExtrasText(x: GeiExtras | null): string {
    if (!x) return '';
    const swing = x.maxSwingPts == null ? '—' : `${Math.round(x.maxSwingPts)}%`;
    return `Lead changes: ${x.leadChanges ?? '—'} | Biggest WP swing: ${swing}${x.rank != null && x.boardHref ? ` | Season rank: ${x.rank} of ${x.n}` : ''} | `;
}
