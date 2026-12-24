/**
 * The career chart ('bball-career-chart', ACC-2026-0518) under the NBA and WNBA player comparison: one stat over every season of up to four
 * careers, lined up by season, age or year in the league. The stats are the player table's (utils/playerTable.ts).
 */
import { addedUp, METRICS, metricOf, type Metric, type SourceRow } from './playerTable';

export const ALIGN = ['season', 'age', 'year'] as const;
export type Align = (typeof ALIGN)[number];
export const ALIGN_LABEL: Record<Align, string> = { season: 'Season', age: 'Age', year: 'Year in the league' };
export const DEFAULT_STAT = 'bpm';
/** A season under this many minutes says little and draws spikes: it is left off the line. */
export const CAREER_FLOOR = 250;

/** Impact beyond BPM is Plus's (owner 2026-12-07): a viewer it is locked for is offered the rest. */
const PLUS_STATS = ['rapm', 'war'];
export const careerStats = (impact: boolean): Metric[] => METRICS.filter((m) => impact || !PLUS_STATS.includes(m.key));
export const parseStat = (raw: string | null, impact: boolean): Metric => metricOf(careerStats(impact).some((m) => m.key === raw) ? raw! : DEFAULT_STAT);
export const parseAlign = (raw: string | null): Align => ALIGN.find((a) => a === raw) ?? 'season';

/** One player's rows, every regular season: the advanced table (age, games, minutes) and the stat's own table. */
export interface CareerRows { id: string; advanced: SourceRow[]; stat: SourceRow[] }
export interface CareerPoint { x: number; value: number; season: number; age: number | null; minutes: number }
export interface CareerLine { id: string; points: CareerPoint[]; /** seasons played but under the floor */ short: number }

export function careerLine(rows: CareerRows, metric: Metric, align: Align): CareerLine {
    const stat = addedUp(rows.stat, 'season');
    const seasons = [...rows.advanced].sort((a, b) => Number(a.season) - Number(b.season));
    let short = 0;
    const points = seasons.flatMap((r, i): CareerPoint[] => {
        const season = Number(r.season), minutes = Number(r.min ?? 0) * Number(r.gp ?? 0), age = r.age == null ? null : Number(r.age);
        if (minutes < CAREER_FLOOR) { if (minutes > 0) short++; return []; }
        const own = metric.source === 'advanced' ? r : stat.get(season);
        const value = own ? metric.value(own) : null, x = align === 'season' ? season : align === 'age' ? age : i + 1;
        return value === null || x === null ? [] : [{ x, value, season, age, minutes }];
    });
    return { id: rows.id, points, short };
}

export interface CareerPlot { width: number; height: number; box: { left: number; top: number; right: number; bottom: number }; x: (v: number) => number; y: (v: number) => number; xTicks: number[]; yTicks: number[] }

const STEPS = [1, 2, 2.5, 5, 10];
/** Up to about `count` round ticks inside a range. */
export function ticks(min: number, max: number, count: number): number[] {
    const raw = (max - min) / count || 1, power = 10 ** Math.floor(Math.log10(raw)), step = STEPS.find((s) => s * power >= raw)! * power;
    return Array.from({ length: Math.floor(max / step + 1e-9) - Math.ceil(min / step - 1e-9) + 1 }, (_, i) => Number(((Math.ceil(min / step - 1e-9) + i) * step).toPrecision(12)));
}

/** The frame, scales, and ticks; null without a point. */
export function careerPlot(lines: readonly { points: readonly { x: number; value: number }[] }[], height = 320): CareerPlot | null {
    const all = lines.flatMap((l) => l.points);
    if (!all.length) return null;
    const width = 720, box = { left: 48, top: 12, right: 704, bottom: height - 40 };
    const xs = all.map((p) => p.x), ys = all.map((p) => p.value);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)], [low, high] = [Math.min(...ys), Math.max(...ys)], pad = (high - low) * 0.08 || Math.abs(high) * 0.1 || 1;
    const [y0, y1] = [low - pad, high + pad];
    const x = (v: number) => (x0 === x1 ? (box.left + box.right) / 2 : box.left + ((v - x0) / (x1 - x0)) * (box.right - box.left));
    const y = (v: number) => box.bottom - ((v - y0) / (y1 - y0)) * (box.bottom - box.top);
    return { width, height, box, x, y, xTicks: ticks(x0, x1, 8).filter(Number.isInteger), yTicks: ticks(y0, y1, 5) };
}
