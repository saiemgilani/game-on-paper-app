/**
 * A player's value as his season went ('cfb-running-value'): the EPA of his plays added up game by game, from the game log rows the
 * page already reads. Pure geometry for a server-drawn SVG, so nothing shifts and no script loads.
 */
import { numberOrNull } from './numberDisplay';
import type { PlayerGameRow } from './players';

export const RUN_W = 640;
export const RUN_H = 284;
const LEFT = 44, RIGHT = 12, TOP = 14, BOTTOM = 70;

/** An opponent under the chart: a school with no abbreviation is its whole name, cut to what the margin holds. */
export const axisTeam = (name: string) => (name.length > 10 ? `${name.slice(0, 9).trimEnd()}…` : name);

export interface RunningPoint { x: number; y: number; opponent: string; opponentId: string; away: boolean; result: string; epa: number; total: number }
export interface RunningValue { points: RunningPoint[]; line: string; zero: number; ticks: { v: number; y: number }[]; best: RunningPoint; worst: RunningPoint; left: number; right: number; bottom: number }

const day = (g: PlayerGameRow) => String(g.game_date ?? '');
/** A round step giving three to six lines. */
function step(span: number): number {
    const raw = span / 4, unit = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map((m) => m * unit).find((s) => s >= raw) ?? unit * 10;
}

/** Null under two games with a value: a line needs two points. */
export function runningValue(games: readonly PlayerGameRow[]): RunningValue | null {
    const played = games.filter((g) => numberOrNull(g.epa) !== null && (numberOrNull(g.plays) ?? 0) > 0)
        // the day first: a bowl's week restarts at 1
        .sort((a, b) => day(a).localeCompare(day(b)) || (numberOrNull(a.week) ?? 0) - (numberOrNull(b.week) ?? 0));
    if (played.length < 2) return null;
    let total = 0;
    const totals = played.map((g) => (total += numberOrNull(g.epa)!));
    const s = step(Math.max(1, Math.max(0, ...totals) - Math.min(0, ...totals)));
    const low = Math.floor(Math.min(0, ...totals) / s) * s, high = Math.ceil(Math.max(0, ...totals) / s) * s;
    const bottom = RUN_H - BOTTOM, right = RUN_W - RIGHT;
    const y = (v: number) => Math.round((TOP + ((high - v) / (high - low)) * (bottom - TOP)) * 10) / 10;
    const x = (i: number) => Math.round((LEFT + 14 + (i * (right - LEFT - 28)) / (played.length - 1)) * 10) / 10;
    const points = played.map((g, i): RunningPoint => ({
        x: x(i), y: y(totals[i]), opponent: String(g.opponent ?? ''), opponentId: String(g.opponent_id ?? ''), away: g.home_away === 'away',
        result: String(g.result ?? ''), epa: numberOrNull(g.epa)!, total: totals[i],
    }));
    const ticks: { v: number; y: number }[] = [];
    for (let k = Math.round(low / s); k <= Math.round(high / s); k++) ticks.push({ v: k * s, y: y(k * s) });
    const byEpa = [...points].sort((a, b) => b.epa - a.epa);
    return { points, line: points.map((p) => `${p.x},${p.y}`).join(' '), zero: y(0), ticks, best: byEpa[0], worst: byEpa[byEpa.length - 1], left: LEFT, right, bottom };
}
