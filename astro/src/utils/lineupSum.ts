/**
 * The sum of a five's daily ratings beside its own net ('bball-lineup-sum', ACC-2026-0462). On 300 NBA fives of 2025-26 the sum guessed the five's later
 * games far better than its own net to that point did (squared error 490 against 901; record: lineup-blend/RESULT.md, project files). The NBA only: no other league's ratings were tested this way.
 */
import type { CurrentImpactRow } from '../resources/currentImpact';
import type { BasketballLeague } from './league';
import { centeredRatings, FIVE } from './lineupBuilder';

export interface FiveRatings { asOf: string; net: Map<number, number> }
export const hasLineupSum = (league: BasketballLeague): boolean => league === 'nba';

/** Every player's net on one rating day, zero at the league's average. */
export const fiveRatings = (asOf: string, rows: readonly CurrentImpactRow[]): FiveRatings => ({ asOf, net: new Map([...centeredRatings(rows)].map(([id, r]) => [id, r.net])) });

/** The five's ratings added up; null unless it is five players and every one is rated. */
export function sumOfFive(ratings: FiveRatings, ids: readonly (string | number | null)[]): number | null {
    const parts = ids.filter((id) => id !== null).map((id) => ratings.net.get(Number(id)));
    return parts.length === FIVE && parts.every((v) => v !== undefined) ? parts.reduce((n, v) => n! + v!, 0)! : null;
}

export const SUM_LABEL = 'Players';
export const SUM_HOVER = "The five players' daily ratings added up: points per 100 possessions against an average team";
export const sumNote = (day: string) => `Players adds up the five players' daily ratings of ${day}. In 2025-26 that guessed a lineup's later games much better than the lineup's own net did.`;
