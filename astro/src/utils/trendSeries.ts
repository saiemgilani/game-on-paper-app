/**
 * What the Metric History and National Trends chart draws for a season (TrendsChart). A missing value is null, which
 * Chart.js leaves as a gap; 0 is a real value and is drawn.
 */
import type { ValueDistribution } from '../resources/chart';

/** The number on the chart's axis (a rate as a percentage), or null when the source has none. */
export function trendPoint(value: unknown, isRate: boolean): number | null {
    if (value == null || (typeof value === 'string' && value.trim() === '')) return null;
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n * (isRate ? 100 : 1) : null;
}

/** A season's box, or null unless all five of its values are there. */
export function trendBox(dist: ValueDistribution | null | undefined, isRate: boolean) {
    const [min, q1, median, q3, max] = [dist?.min, dist?.q1, dist?.median, dist?.q3, dist?.max].map((v) => trendPoint(v, isRate));
    if (min == null || q1 == null || median == null || q3 == null || max == null) return null;
    return { min, q1, median, mean: median, q3, max, whiskerMax: max, whiskerMin: min };
}

/** The points a trend line is fitted to: the seasons with a value. */
export function trendFitPoints(points: readonly { x: number; y: number | null }[]): [number, number][] {
    return points.flatMap(({ x, y }): [number, number][] => (y == null ? [] : [[x, y]]));
}
