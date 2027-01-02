/**
 * Any stat on either axis of the lineup bubbles ('bball-lineup-axes', ACC-2026-0520): ?x= and ?y= over the Lineups table's own columns, and the
 * chart's frame with the rest of the league's units behind the team's.
 */
import { ticks } from './careerChart';

/** A column of the Lineups table that can be an axis. `fmt` is the table's. */
export interface LineupAxis { key: string; label: string; hover: string; fmt: (v: number | null) => string }
export interface LineupAxes { x: string; y: string; /** the league's units over the same gate without this team's, [x, y]; null when the read failed */ league: [number, number][] | null }

export const DEFAULT_X = 'poss';
export const DEFAULT_Y = 'net_rtg';
/** ?x= / ?y=: one of the keys offered, or the default. */
export const parseAxis = (raw: string | null, keys: readonly string[], otherwise: string): string => (raw !== null && keys.includes(raw) ? raw : otherwise);

/** Lower is better for these, so their axis runs from high to low: better is always right and up. */
const LOWER = new Set(['def_rtg', 'tov_pct', 'opp_efg_pct', 'opp_orb_pct', 'opp_ft_rate', 'opp_rim_pct', 'opp_mid_pct', 'opp_fg3_pct']);
export const lowerIsBetter = (key: string): boolean => LOWER.has(key);

interface Scale { at: (v: number) => number; ticks: number[] }
export interface AxesPlot { width: number; height: number; box: { left: number; top: number; right: number; bottom: number }; x: Scale; y: Scale }

/** Linear over the values with a little room at both ends; `from` is where the worst goes. */
function scale(values: number[], from: number, to: number, flip: boolean, count: number): Scale {
    const low = Math.min(...values), high = Math.max(...values), pad = (high - low) * 0.05 || Math.abs(high) * 0.1 || 1;
    const [a, b] = flip ? [high + pad, low - pad] : [low - pad, high + pad];
    return { at: (v) => from + ((v - a) / (b - a)) * (to - from), ticks: ticks(low - pad, high + pad, count) };
}

/** The frame over every point drawn, the league's included; null without one. */
export function axesPlot(points: readonly (readonly [number, number])[], xKey: string, yKey: string): AxesPlot | null {
    if (!points.length) return null;
    const width = 720, height = 380, box = { left: 60, top: 12, right: 704, bottom: height - 48 };
    return {
        width, height, box,
        x: scale(points.map((p) => p[0]), box.left, box.right, lowerIsBetter(xKey), 7),
        y: scale(points.map((p) => p[1]), box.bottom, box.top, lowerIsBetter(yKey), 6),
    };
}

/** The league's units as one path of round dots (a zero-length stroke each), so hundreds of them cost a few bytes apiece. */
export const dotsPath = (plot: AxesPlot, points: readonly (readonly [number, number])[]): string =>
    points.map(([x, y]) => `M${Math.round(plot.x.at(x))} ${Math.round(plot.y.at(y))}h0`).join('');
