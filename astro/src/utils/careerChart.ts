/**
 * The career chart ('bball-career-chart', ACC-2026-0518) under the player comparison: one stat over every season of up to five careers, lined
 * up by season, age or year; the NBA and WNBA also by career game or date (utils/careerGames.ts). The pro stats are the player table's
 * (utils/playerTable.ts).
 */
import { addedUp, METRICS, type Metric, type SourceRow } from './playerTable';

export const ALIGN = ['season', 'age', 'year', 'game', 'date'] as const;
export type Align = (typeof ALIGN)[number];
/** College has no ages, and no game log to draw a career from. */
const COLLEGE_ALIGN: readonly Align[] = ['season', 'year'];
export const alignsFor = (college: boolean): readonly Align[] => (college ? COLLEGE_ALIGN : ALIGN);
export const alignLabel = (align: Align, college: boolean): string => ({ season: 'Season', age: 'Age', year: college ? 'Year in college' : 'Year in the league', game: 'Career game', date: 'Date' })[align];
export const byGame = (align: Align): align is 'game' | 'date' => align === 'game' || align === 'date';
/** Careers on one chart: its page compares one more player than football's four. */
export const MAX_CAREERS = 5;
export const DEFAULT_STAT = 'bpm';
/** A season under this many minutes says little and draws spikes: it is left off the line. */
export const CAREER_FLOOR = 250;

/** Impact beyond BPM is Plus's (owner 2026-12-07): a viewer it is locked for is offered the rest. */
const PLUS_STATS = ['rapm', 'war'];
export const careerStats = (impact: boolean): Metric[] => METRICS.filter((m) => impact || !PLUS_STATS.includes(m.key));

/** College's, one row a season each: the box rates ('advanced'), the shooting season ('base') and the box plus-minus ('impact'). */
const col = (key: string, label: string, hover: string, group: string, source: Metric['source'], c: string, fmt: Metric['fmt'] = 'dec'): Metric =>
    ({ key, label, hover, group, source, cols: [c], value: (r) => { const v = r[c]; return typeof v === 'number' && Number.isFinite(v) ? v : null; }, fmt, high: true });
const COLLEGE_METRICS: readonly Metric[] = [
    col('pts', 'PTS', 'Points per 36 minutes', 'Per 36 minutes', 'advanced', 'pts_per36'), col('reb', 'REB', 'Rebounds per 36 minutes', 'Per 36 minutes', 'advanced', 'reb_per36'),
    col('ast', 'AST', 'Assists per 36 minutes', 'Per 36 minutes', 'advanced', 'ast_per36'),
    col('ts', 'TS%', 'True shooting percentage', 'Shooting', 'base', 'ts_pct', 'pct'), col('efg', 'eFG%', 'Effective field-goal percentage', 'Shooting', 'base', 'efg_pct', 'pct'),
    col('fg3', '3P%', 'Three-point percentage', 'Shooting', 'base', 'fg3_pct', 'pct'), col('ft', 'FT%', 'Free-throw percentage', 'Shooting', 'base', 'ft_pct', 'pct'),
    { ...col('usg', 'USG%', "Share of the team's plays used while on the floor", 'Role', 'advanced', 'usg_pct', 'pct'), value: (r) => (typeof r.usg_pct === 'number' ? r.usg_pct / 100 : null) },
    col('bpm', 'BPM', 'Box plus-minus, points per 100 possessions', 'Impact', 'impact', 'box_bpm', 'signed'), col('obpm', 'OBPM', 'Offensive box plus-minus', 'Impact', 'impact', 'box_obpm', 'signed'),
    col('dbpm', 'DBPM', 'Defensive box plus-minus', 'Impact', 'impact', 'box_dbpm', 'signed'),
];
export const seasonStats = (impact: boolean, college: boolean): Metric[] => (college ? [...COLLEGE_METRICS] : careerStats(impact));
export const parseStat = (raw: string | null, impact: boolean, college = false): Metric => { const all = seasonStats(impact, college); return all.find((m) => m.key === raw) ?? all.find((m) => m.key === DEFAULT_STAT)!; };
export const parseAlign = (raw: string | null, college = false): Align => alignsFor(college).find((a) => a === raw) ?? 'season';

/** One player's rows, every regular season: the table with games and minutes (and the pros' age), and the stat's own table. */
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

/** The frame, scales, and ticks; null without a point. `below`: room under the frame for the missed games, `also`: where on the x axis they fall. */
export function careerPlot(lines: readonly { points: readonly { x: number; value: number }[] }[], height = 320, below = 0, also: readonly number[] = []): CareerPlot | null {
    const all = lines.flatMap((l) => l.points);
    if (!all.length) return null;
    const width = 720, box = { left: 48, top: 12, right: 704, bottom: height - 40 - below };
    const xs = [...all.map((p) => p.x), ...also], ys = all.map((p) => p.value);
    const [x0, x1] = [Math.min(...xs), Math.max(...xs)], [low, high] = [Math.min(...ys), Math.max(...ys)], pad = (high - low) * 0.08 || Math.abs(high) * 0.1 || 1;
    const [y0, y1] = [low - pad, high + pad];
    const x = (v: number) => (x0 === x1 ? (box.left + box.right) / 2 : box.left + ((v - x0) / (x1 - x0)) * (box.right - box.left));
    const y = (v: number) => box.bottom - ((v - y0) / (y1 - y0)) * (box.bottom - box.top);
    return { width, height, box, x, y, xTicks: ticks(x0, x1, 8).filter(Number.isInteger), yTicks: ticks(y0, y1, 5) };
}
