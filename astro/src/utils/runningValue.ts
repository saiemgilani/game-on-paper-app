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

function kickoff(g: PlayerGameRow) {
    const date = g.game_date;
    if (typeof date !== 'string') return NaN;
    const day = date.slice(0, 10);
    const time = Date.parse(day);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(time) || !new Date(time).toISOString().startsWith(day)) return NaN;
    return Date.parse(date);
}
/** A round step giving three to six lines. */
function step(span: number): number {
    const raw = span / 4, unit = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map((m) => m * unit).find((s) => s >= raw) ?? unit * 10;
}

/** Null under two games with a value: a line needs two points. */
export function runningValue(games: readonly PlayerGameRow[]): RunningValue | null {
    const distinct = new Map<string, PlayerGameRow>();
    for (const g of games) {
        const plays = numberOrNull(g.plays), id = String(g.game_id ?? '');
        if (numberOrNull(g.epa) === null || plays === null || !Number.isSafeInteger(plays) || plays <= 0) continue;
        // A season total needs an unambiguous timeline. Do not count a
        // replay twice or pick one of two contradictory credits.
        if (!/^[1-9]\d*$/.test(id) || !Number.isFinite(kickoff(g))) return null;
        const prior = distinct.get(id);
        if (prior && (numberOrNull(prior.epa) !== numberOrNull(g.epa) || numberOrNull(prior.plays) !== plays
            || kickoff(prior) !== kickoff(g) || String(prior.opponent_id) !== String(g.opponent_id)
            || prior.home_away !== g.home_away || prior.result !== g.result || prior.opponent !== g.opponent)) return null;
        distinct.set(id, g);
    }
    // The actual instant first: a bowl's week restarts at 1.
    const played = [...distinct.values()].sort((a, b) => kickoff(a) - kickoff(b) || String(a.game_id).localeCompare(String(b.game_id)));
    if (played.length < 2) return null;
    let total = 0;
    const totals = played.map((g) => (total += numberOrNull(g.epa)!));
    const s = step(Math.max(1, Math.max(0, ...totals) - Math.min(0, ...totals)));
    const low = Math.floor(Math.min(0, ...totals) / s) * s;
    const high = Math.max(low + s, Math.ceil(Math.max(0, ...totals) / s) * s);
    if (!Number.isFinite(high - low)) return null;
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
