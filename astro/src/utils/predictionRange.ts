/**
 * How often the stated chances came true ('prediction-expected-wins'), beside the calibration of the prediction tracker: in each group of stated
 * chances, the favorites' wins, the wins those chances add up to, and the range luck alone leaves room for. Over the same games as
 * `scorePredictions`: recorded before the start, final, with a projected winner and no tie. Pure.
 */
import { isLeakFree, projectedWinner, type PredictionRecord, type PredictionScore } from './predictionScores';

export interface ExpectedWins { label: string; games: number; wins: number; expected: number; low: number; high: number }
/** The range holds the wins this often when every chance is right. */
export const RANGE_LEVEL = 0.9;

/** The middle `level` of how many of these independent chances come true: exact, one game at a time. */
export function winRange(chances: readonly number[], level = RANGE_LEVEL): { low: number; high: number } {
    const odds = new Float64Array(chances.length + 1);
    odds[0] = 1;
    chances.forEach((p, i) => { for (let k = i + 1; k > 0; k--) odds[k] = odds[k] * (1 - p) + odds[k - 1] * p; odds[0] *= 1 - p; });
    const tail = (1 - level) / 2, at = (share: number) => { let sum = 0, k = 0; while (k < chances.length && (sum += odds[k]) < share) k++; return k; };
    return { low: at(tail), high: at(1 - tail) };
}

/** One row a group of `score.calibration` with games, then every game together. Empty with nothing decided. */
export function expectedWins(records: readonly PredictionRecord[], bins: PredictionScore['calibration']): ExpectedWins[] {
    const picks = records.flatMap((r) => {
        const pick = projectedWinner(r), diff = r.final ? r.final.home - r.final.away : 0;
        return pick === null || diff === 0 || !isLeakFree(r) ? [] : [{ p: pick === 'home' ? r.pHome : 1 - r.pHome, won: (pick === 'home') === (diff > 0) }];
    });
    const row = (label: string, of: typeof picks): ExpectedWins => ({ label, games: of.length, wins: of.filter((g) => g.won).length, expected: of.reduce((a, g) => a + g.p, 0), ...winRange(of.map((g) => g.p)) });
    const groups = bins.map((b, i) => row(b.label, picks.filter((g) => g.p >= b.lo && (g.p < b.hi || i === bins.length - 1)))).filter((g) => g.games > 0);
    return groups.length ? [...groups, row('All games', picks)] : [];
}
