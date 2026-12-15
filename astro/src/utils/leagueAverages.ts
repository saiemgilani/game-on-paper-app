import type { SDVLeagueAverage } from '../resources/sdv';
import type { League } from './league';
import { numberOrNull } from './misc';

/** The level a football season board's rows belong to: FBS for college, the league for the NFL. */
export const leaderboardLevel = (league: League): string => (league === 'nfl' ? 'nfl' : 'fbs');

/**
 * Whether a value sits on the worse side of the league mean; `lowerIsBetter` flips it for a column the board
 * ranks lowest-first. A missing value or a missing mean is never below: it is left alone, not muted.
 */
export function isBelowAverage(value: unknown, avg: SDVLeagueAverage | undefined, lowerIsBetter: boolean): boolean {
    const v = numberOrNull(value);
    const mean = numberOrNull(avg?.mean);
    if (v === null || mean === null) return false;
    return lowerIsBetter ? v > mean : v < mean;
}

/** `${category}:${metric}` -> that season's baseline row, for one level. */
export type LeagueAverageIndex = Map<string, SDVLeagueAverage>;

export function indexLeagueAverages(rows: SDVLeagueAverage[], level: string): LeagueAverageIndex {
    const out: LeagueAverageIndex = new Map();
    for (const r of rows) if (r.level === level) out.set(`${r.category}:${r.metric}`, r);
    return out;
}

export function leagueAverageFor(index: LeagueAverageIndex, category: string, metric: string): SDVLeagueAverage | undefined {
    return index.get(`${category}:${metric}`);
}
