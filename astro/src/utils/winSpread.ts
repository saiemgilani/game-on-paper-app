/**
 * The chance of every win total and every finishing place on a team's page ('bball-odds-history', ACC-2026-0529), from the latest day's simulation.
 * The places are the producer's own shares. The win totals are published as an average and a spread (`proj_wins`, `proj_wins_sd`), so their shape is
 * worked out here: the games left are a beta-binomial draw with that average and spread, which keeps every total between the wins so far and
 * winning out. Against the 10,000 simulated seasons themselves on eight NBA and WNBA dates from 2024-12-20 to 2026-12-25, the chance of a total or
 * more was within 1 point in 100 for every team on seven of them, and within 2.5 on the eighth, three weeks from the end.
 */
import { isNcaaDashboards } from '../basketball/dashboards';
import type { BasketballLeague } from './league';
import type { SimDay } from './oddsHistory';

export interface Chance { at: number; p: number }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Lanczos: ln of the gamma function, for x > 0. */
function lnGamma(x: number): number {
    const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
    const t = x + 5.5, sum = c.reduce((s, v, i) => s + v / (x + 1 + i), 1.000000000190015);
    return (x + 0.5) * Math.log(t) - t + Math.log((2.5066282746310005 * sum) / x);
}
/** The normal curve's share below z (Abramowitz and Stegun 26.2.17, within 1e-7). */
function below(z: number): number {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const tail = (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - tail : tail;
}
const scaled = (weights: readonly number[], from: number): Chance[] => {
    const total = weights.reduce((a, b) => a + b, 0);
    return weights.map((w, i) => ({ at: from + i, p: w / total }));
};

/** The chance of each win total still possible; null without a simulation, and one sure total once the games are played. */
export function winSpread(day: SimDay): Chance[] | null {
    const wins = num(day.wins), left = num(day.games_remaining), mean = num(day.proj_wins), sd = num(day.proj_wins_sd);
    // Only NBA and WNBA regular seasons feed this chart. Bound the array before allocating it.
    if (wins === null || left === null || !Number.isInteger(wins) || !Number.isInteger(left)
        || wins < 0 || left < 0 || wins + left > 82) return null;
    if (left === 0) return [{ at: wins, p: 1 }];
    if (mean === null || mean < wins || mean > wins + left || sd === null || sd < 0) return null;
    if (sd === 0) return [{ at: Math.round(mean), p: 1 }];
    const share = (mean - wins) / left, coin = left * share * (1 - share);
    // a spread no wider than coin flips of one chance: lopsided games near the end of a season, where the normal curve fits
    const rho = coin > 0 && left > 1 ? ((sd * sd) / coin - 1) / (left - 1) : 0;
    if (!(rho > 1e-6 && rho < 1)) return scaled(Array.from({ length: left + 1 }, (_, k) => Math.max(0, below((wins + k + 0.5 - mean) / sd) - below((wins + k - 0.5 - mean) / sd))), wins);
    const s = 1 / rho - 1, a = share * s, b = (1 - share) * s;
    const logs = Array.from({ length: left + 1 }, (_, k) => lnGamma(left + 1) - lnGamma(k + 1) - lnGamma(left - k + 1) + lnGamma(k + a) + lnGamma(left - k + b) - lnGamma(left + a + b));
    // from the likeliest one: with a small rho, a and b are in the thousands and every plain weight rounds to zero
    const top = Math.max(...logs);
    return scaled(logs.map((v) => Math.exp(v - top)), wins);
}

/** The totals worth drawing: from the first to the last with at least `floor` of the seasons. */
export function shown(all: readonly Chance[], floor = 0.005): Chance[] {
    const first = all.findIndex((c) => c.p >= floor), last = all.length - 1 - [...all].reverse().findIndex((c) => c.p >= floor);
    return first < 0 ? [...all] : all.slice(first, last + 1);
}
export const likeliest = (all: readonly Chance[]): Chance => all.reduce((best, c) => (c.p > best.p ? c : best));
export const atLeast = (all: readonly Chance[], n: number): number => all.reduce((s, c) => s + (c.at >= n ? c.p : 0), 0);

const PLACES = 15;
/** The chance of each place in the conference (the NBA) or the league (the WNBA's playoff seeding); null when the day has none. */
export function places(day: SimDay): Chance[] | null {
    const all = Array.from({ length: PLACES }, (_, i) => ({ at: i + 1, p: num(day[`p_seed_${i + 1}`]) })).flatMap((c) => (c.p === null ? [] : [{ at: c.at, p: c.p }]));
    if (all.some(c => c.p < 0 || c.p > 1)) return null;
    // Missing zero-probability seeds are harmless, missing probability mass is not.
    return Math.abs(all.reduce((sum, c) => sum + c.p, 0) - 1) < 1e-6 ? all : null;
}

/** The columns the two charts read; college publishes no spread of its win totals. */
export const spreadColumns = (league: BasketballLeague): string[] =>
    (isNcaaDashboards(league) ? [] : ['wins', 'games_remaining', 'proj_wins', 'proj_wins_sd', 'conference', ...Array.from({ length: PLACES }, (_, i) => `p_seed_${i + 1}`)]);
