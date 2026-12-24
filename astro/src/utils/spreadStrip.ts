// The basketball leaderboards' spread chart ('bball-spread-chart'): where every row of the board falls on the column it is
// sorted by, one dot a row, drawn beside the table it is read from (components/leaderboards/SpreadStrip.astro).
import { generateColorRampValue } from './misc';

export interface SpreadRow {
    /** who the dot is, for its hover text and the end labels */
    name: string;
    /** the number the table prints, in its own unit; null = the row has none and is left out */
    value: number | null;
    /** the producer's percentile (0 to 100) the table's cell is shaded by; null = unshaded */
    pct: number | null;
}

export interface SpreadDot {
    name: string;
    value: number;
    /** 0 to 100 along the axis, the value itself: dots are never moved sideways */
    x: number;
    /** rows from the middle line: 0, 1, -1, 2, -2, ... */
    level: number;
    /** the site's green to purple class, or null for a plain dot */
    tone: string | null;
}

export interface Spread {
    dots: SpreadDot[];
    /** the axis ends, the lowest and highest values on the board */
    min: number;
    max: number;
    median: number;
    medianX: number;
    /** the tallest stack on either side of the middle line, which sets the vertical step */
    maxLevel: number;
    /** the dots at the two ends, named under the axis; a tie goes to the row higher on the board */
    low: SpreadDot;
    high: SpreadDot;
}

/** fewer rows than this and the table says it all */
export const SPREAD_MIN_ROWS = 8;
/** dots closer than this share of the axis are stacked instead of drawn over each other: about one dot's width at 390 px */
export const DOT_PCT = 2.4;

const median = (sorted: number[]): number => {
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Places the rows (in the table's order). Null when there are too few values, or they are all the same. */
export function spreadStrip(rows: SpreadRow[]): Spread | null {
    const held = rows.filter((r): r is SpreadRow & { value: number } => r.value != null && Number.isFinite(r.value));
    if (held.length < SPREAD_MIN_ROWS) return null;
    const sorted = held.map((r) => r.value).sort((a, b) => a - b);
    const min = sorted[0];
    const max = sorted[sorted.length - 1];
    if (min === max) return null;
    const at = (v: number) => ((v - min) / (max - min)) * 100;
    const dots = held.map((r): SpreadDot => ({ name: r.name, value: r.value, x: at(r.value), level: 0, tone: generateColorRampValue(r.pct, 100) }));
    // from the left, each dot takes the free level nearest the middle line: one whose last dot is a full width behind it
    const last: number[] = [];
    for (const d of [...dots].sort((a, b) => a.x - b.x)) {
        let n = 0;
        while (last[n] !== undefined && d.x - last[n] < DOT_PCT) n++;
        last[n] = d.x;
        d.level = n % 2 === 1 ? (n + 1) / 2 : -n / 2 || 0; // 0, 1, -1, 2, -2, ...
    }
    const mid = median(sorted);
    return {
        dots, min, max, median: mid, medianX: at(mid),
        maxLevel: Math.max(...dots.map((d) => Math.abs(d.level))),
        low: dots.find((d) => d.value === min)!, high: dots.find((d) => d.value === max)!,
    };
}
