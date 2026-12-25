/**
 * The sum of a five's daily ratings beside its own net ('bball-lineup-sum', ACC-2026-0462). On 300 NBA fives of 2025-26 the sum guessed the five's later
 * games far better than its own net to that point did (squared error 490 against 901; record: lineup-blend/RESULT.md, project files).  The WNBA's sum
 * runs too wide: over its 2023 to 2026 seasons a point of summed rating was worth 0.85 on offense and 0.89 on defense (lineup-coverage/RESULT.md), so its
 * column is 0.85 of the sum. College has no daily ratings.
 */
import type { CurrentImpactRow } from '../resources/currentImpact';
import type { BasketballLeague } from './league';
import { centeredRatings, FIVE } from './lineupBuilder';

export interface FiveRatings { asOf: string; net: Map<number, number>; /** what each rating was multiplied by, when it was */ scale?: number }
export const WNBA_SCALE = 0.85;
export const hasLineupSum = (league: BasketballLeague): boolean => league === 'nba' || league === 'wnba';

/** Every player's net on one rating day, zero at the league's average. */
export const fiveRatings = (asOf: string, rows: readonly CurrentImpactRow[], league: BasketballLeague = 'nba'): FiveRatings => {
    const scale = league === 'wnba' ? WNBA_SCALE : 1;
    return { asOf, net: new Map([...centeredRatings(rows)].map(([id, r]) => [id, scale * r.net])), ...(scale === 1 ? {} : { scale }) };
};

/** The five's ratings added up; null unless it is five players and every one is rated. */
export function sumOfFive(ratings: FiveRatings, ids: readonly (string | number | null)[]): number | null {
    const parts = ids.filter((id) => id !== null).map((id) => ratings.net.get(Number(id)));
    return parts.length === FIVE && parts.every((v) => v !== undefined) ? parts.reduce((n, v) => n! + v!, 0)! : null;
}

export const SUM_LABEL = 'Players';
export const SUM_HOVER = "The five players' daily ratings added up: points per 100 possessions against an average team";
/** The ratings are the season's latest: they are built from the games the lineup's own net counts, so the two agreeing is no forecast. */
const SEEN = "The ratings already include these games, so read the column as what the five are worth, not as a forecast of the net beside it.";
export const sumNote = (day: string, { scale }: Pick<FiveRatings, 'scale'>) => (scale
    ? `Players adds up the five players' daily ratings of ${day} and takes ${Math.round(100 * scale)}% of it: from 2023 to 2026 the plain sum made good lineups look too good and bad ones too bad. ${SEEN}`
    : `Players adds up the five players' daily ratings of ${day}. In 2025-26 that guessed a lineup's later games much better than the lineup's own net did. ${SEEN}`);
