import type { SDVLeagueAverage } from '../resources/sdv';
import type { League } from './league';

/** The level a football season board's rows belong to: FBS for college, the league for the NFL. */
export const leaderboardLevel = (league: League): string => (league === 'nfl' ? 'nfl' : 'fbs');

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
