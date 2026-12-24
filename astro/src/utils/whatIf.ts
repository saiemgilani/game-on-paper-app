/**
 * The shared arithmetic of the college what-if pages: /playoff/pick ('cfb-bracket-picker'), /playoff/formats ('cfb-playoff-formats') and
 * /schedule-swap ('cfb-schedule-swap'). Every game is the site's pregame model (resources/sdv/predictions.ts) on two teams'
 * opponent-adjusted net EPA per play, so a page's numbers follow from its games alone: no simulation, the same answer every time.
 */
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../resources/sdv/predictions';

/**
 * How the model has done with ratings frozen before the bowls: every postseason game between two rated teams, 2004 to 2026-12-24
 * (python/tools/check_selection_day_model.py). It gave its favorites 60.6% on average and they won 56.7%.
 */
export const SELECTION_DAY_RECORD = { games: 822, expected: 0.606, right: 0.567 };

/** Team a's chance of beating team b; `site` is a's. */
export function winChance(a: number, b: number, site: 'home' | 'away' | 'neutral' = 'neutral'): number {
    const p = site === 'away'
        ? 1 - calculatePredictedWinProb(calculatePredictedPointMargin(a, b, false))!
        : calculatePredictedWinProb(calculatePredictedPointMargin(b, a, site === 'neutral'))!;
    return p;
}

/** The chance of each number of wins from 0 up, from each game's chance. */
export function winDistribution(chances: readonly number[]): number[] {
    let dist = [1];
    for (const p of chances) {
        const next = Array.from({ length: dist.length + 1 }, () => 0);
        dist.forEach((d, wins) => { next[wins] += d * (1 - p); next[wins + 1] += d * p; });
        dist = next;
    }
    return dist;
}
export const atLeast = (dist: readonly number[], wins: number): number => dist.slice(Math.max(0, wins)).reduce((a, b) => a + b, 0);

/** The seeds of a full bracket of `size` (a power of two), top to bottom: neighbours meet, and the best two can meet only in the last round. */
export function bracketOrder(size: number): number[] {
    let order = [1];
    while (order.length < size) {
        const n = order.length * 2 + 1;
        order = order.flatMap((s) => [s, n - s]);
    }
    return order;
}

export type Beats = (seed: number, opponent: number, round: number) => number;
/**
 * Each seed's chance to be alive after each round (`[seed][round]`, round 0 being everyone in the field) of a bracket of `field` teams, the
 * seeds past it being byes. Exact: every path is weighed, nothing is drawn at random.
 */
export function bracketChances(field: number, beats: Beats): Map<number, number[]> {
    const size = 2 ** Math.ceil(Math.log2(field));
    let slots = bracketOrder(size).map((s) => new Map(s <= field ? [[s, 1]] : []));
    const out = new Map(Array.from({ length: field }, (_, i) => [i + 1, [1]]));
    for (let round = 1; slots.length > 1; round++) {
        slots = Array.from({ length: slots.length / 2 }, (_, i) => {
            const [a, b] = [slots[2 * i], slots[2 * i + 1]];
            const next = new Map<number, number>();
            for (const [side, other] of [[a, b], [b, a]]) {
                for (const [s, p] of side) next.set(s, other.size ? p * [...other].reduce((sum, [o, q]) => sum + q * beats(s, o, round), 0) : p);
            }
            return next;
        });
        for (const slot of slots) for (const [s, p] of slot) out.get(s)!.push(p);
    }
    return out;
}

export interface RatedTeam { id: string; name: string; conference: string | null; /** opponent-adjusted net EPA per play */ rating: number }
