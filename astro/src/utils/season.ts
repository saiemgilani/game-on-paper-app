/**
 * The football season a date belongs to (ACC-2026-0243). College football and the NFL key a season by the year it
 * kicks off: the 2026 season runs through the January 2027 title game and the February Super Bowl. A new season
 * opens on August 20 (UTC), before the earliest week-0 kickoff, so the scoreboard and the game pages read the new
 * season from its first snap; its boards fill in as the games are played.
 *
 * Basketball is keyed the other way, by the year a season ends (2026-27 is 2027), and does not use this rule: its
 * last season is the data releases' (nba/seasonRange.ts LAST_KNOWN_SEASON and the like), bumped as a season lands.
 *
 * No imports, so the build scripts can load it as plain TypeScript (scripts/seed-local-stores.mjs).
 */
export const FOOTBALL_SEASON_FLIP = { month: 8, day: 20 } as const; // August 20, calendar month (1-12)
/** The day a season's metrics are released (METRIC_YEAR): the leaderboards, predictions and season links stay on
 * the last full season until the new one has a few weeks of games. 2026's were released on September 21. */
export const METRIC_SEASON_RELEASE = { month: 9, day: 21 } as const; // September 21

/** Inclusive years in ascending order, shared by the football and basketball season pickers. */
export function seasonRange(first: number, last: number): number[] {
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

export function footballSeason(at: Date, flip: { month: number; day: number } = FOOTBALL_SEASON_FLIP): number {
    const year = at.getUTCFullYear();
    const month = at.getUTCMonth() + 1;
    const flipped = month > flip.month || (month === flip.month && at.getUTCDate() >= flip.day);
    return flipped ? year : year - 1;
}
