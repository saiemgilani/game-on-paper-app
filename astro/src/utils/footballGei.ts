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
 * When a football season's ranks stop moving: every college and NFL postseason game (the national championship, the
 * Super Bowl) is played by February 20 of the following year. Until then each new final re-ranks the season.
 */
export function rankSettlesAt(season: number): number {
    return Date.UTC(season + 1, 1, 20);
}

/**
 * The extras for a completed row; null when there is no row or the producer did not count the game as completed.
 * The season rank shows only once the season's ranks are settled (rankSettlesAt): a final page is cached for up to a
 * year, and the route (routes/game.ts) holds a page with an unsettled rank only until then. It links to `boardPath`
 * for the row's own season.
 */
export function geiExtrasOf(row: GameExcitementRow | null | undefined, boardPath: string | null, now: number = Date.now()): GeiExtras | null {
    if (!row || row.completed !== true) return null;
    const settled = Number.isInteger(row.season) && row.season >= 1000 && now >= rankSettlesAt(row.season);
    const { gei_rank: place, gei_n: size, lead_changes: changes, max_swing_pts: swing } = row;
    const ranked = settled && !!boardPath && place != null && size != null
        && Number.isSafeInteger(place) && Number.isSafeInteger(size) && place > 0 && place <= size;
    return {
        leadChanges: changes != null && Number.isSafeInteger(changes) && changes >= 0 ? changes : null,
        maxSwingPts: swing != null && Number.isFinite(swing) && swing >= 0 && swing <= 100 ? swing : null,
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
