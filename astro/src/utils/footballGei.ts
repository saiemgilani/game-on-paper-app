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
 * The season rank shows only for a season before `currentSeason`: a final page is cached for a year, and a season being
 * played re-ranks every night. It links to `boardPath` for the row's own season.
 */
export function geiExtrasOf(row: GameExcitementRow | null | undefined, boardPath: string | null, currentSeason: number): GeiExtras | null {
    if (!row || row.completed !== true) return null;
    const settled = row.season != null && row.season < currentSeason;
    const ranked = settled && row.gei_rank != null && !!boardPath;
    return {
        leadChanges: row.lead_changes, maxSwingPts: row.max_swing_pts,
        rank: ranked ? row.gei_rank : null, n: ranked ? row.gei_n : null,
        boardHref: ranked ? `${boardPath}?season=${row.season}` : null,
    };
}

/** The words the extras add to the line, for the CLS placeholder that repeats the chart's line invisibly. */
export function geiExtrasText(x: GeiExtras | null): string {
    if (!x) return '';
    const swing = x.maxSwingPts == null ? '—' : `${Math.round(x.maxSwingPts)}%`;
    return `Lead changes: ${x.leadChanges ?? '—'} | Biggest WP swing: ${swing}${x.rank != null && x.boardHref ? ` | Season rank: ${x.rank} of ${x.n}` : ''} | `;
}
