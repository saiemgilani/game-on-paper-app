/**
 * When a team's players play ('bball-rotation-minutes', ACC-2026-0521): for each minute of regulation, the share of a player's games spent on the
 * floor then, over a season or its last games. From sdv-db's game_stints, a row a stretch on the floor.
 */
export interface StintRow { game_id: string; player_id: string | number; period: number; clock_in: number; clock_out: number }
export const ROTATION_GAMES = ['all', '5', '10', '20'] as const;
export type RotationGames = (typeof ROTATION_GAMES)[number];
/** The rows a rotation shows; the rest are two-way players and blowout minutes. */
export const ROTATION_ROWS = 13;

export interface RotationPlayer {
    id: string; name: string; games: number; starts: number;
    /** regulation minutes per game played, in all and by period */
    minutes: number; byPeriod: number[];
    /** one a minute of regulation: the share of the games played spent on the floor, 0 to 1 */
    shares: number[];
}
export interface Rotation { games: number; players: RotationPlayer[]; more: number }

/** The last `n` of a team's games that have stints, by day; every one for 'all'. A game with no known day is the oldest. */
export function pickGames(stints: readonly StintRow[], days: ReadonlyMap<string, string>, last: RotationGames): Set<string> {
    const ids = [...new Set(stints.map((s) => String(s.game_id)))].sort((a, b) => (days.get(a) ?? '').localeCompare(days.get(b) ?? '') || a.localeCompare(b));
    return new Set(last === 'all' ? ids : ids.slice(-Number(last)));
}

/** Overtime is left out: few games have it, and its minutes line up with nothing. */
export function rotationMinutes(stints: readonly StintRow[], games: ReadonlySet<string>, names: ReadonlyMap<string, string>, reg: { periods: number; periodMinutes: number }): Rotation {
    const len = reg.periodMinutes * 60, total = reg.periods * reg.periodMinutes;
    const people = new Map<string, { games: Set<string>; starts: number; seconds: number[] }>();
    for (const s of stints) {
        const game = String(s.game_id), period = Number(s.period);
        if (!games.has(game)) continue;
        const id = String(s.player_id), p = people.get(id) ?? { games: new Set<string>(), starts: 0, seconds: Array<number>(total).fill(0) };
        people.set(id, p);
        p.games.add(game);
        if (period > reg.periods) continue;
        // clocks run down; from here on, seconds since the period began
        const on = len - Number(s.clock_in), off = len - Number(s.clock_out);
        if (period === 1 && on === 0) p.starts++;
        for (let m = Math.floor(on / 60); m * 60 < off && m < reg.periodMinutes; m++) p.seconds[(period - 1) * reg.periodMinutes + m] += Math.min(off, (m + 1) * 60) - Math.max(on, m * 60);
    }
    const all = [...people].map(([id, p]): RotationPlayer & { total: number } => {
        const n = p.games.size, byPeriod = Array.from({ length: reg.periods }, (_, i) => p.seconds.slice(i * reg.periodMinutes, (i + 1) * reg.periodMinutes).reduce((a, b) => a + b, 0) / 60 / n);
        // a stretch that ends as the next begins can add a hair over the minute
        return { id, name: names.get(id) ?? `#${id}`, games: n, starts: p.starts, minutes: byPeriod.reduce((a, b) => a + b, 0), byPeriod, shares: p.seconds.map((s) => Math.min(1, s / 60 / n)), total: p.seconds.reduce((a, b) => a + b, 0) };
    }).filter((p) => p.total > 0).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    return { games: games.size, players: all.slice(0, ROTATION_ROWS).map(({ total: _, ...p }) => p), more: Math.max(0, all.length - ROTATION_ROWS) };
}

/** One game of one player's season: every stretch on the floor, in seconds since the tip, overtime included. No bars: the player did not play. */
export interface ShiftGame { id: string; date: string | null; opponent: string | null; home: boolean | null; neutral: boolean; win: boolean | null; minutes: number; started: boolean; bars: { from: number; to: number; label: string }[] }
/** Overtime is five minutes in every league. */
const OVERTIME = 300;
export interface ShiftDay { id: string; date: string; home: boolean | null; opponent: string | null; win: boolean | null; neutral?: boolean }

/** Where a period starts, in seconds since the tip. */
export const periodStart = (period: number, reg: { periods: number; periodMinutes: number }): number =>
    Math.min(period - 1, reg.periods) * reg.periodMinutes * 60 + Math.max(0, period - 1 - reg.periods) * OVERTIME;

/** One player's stretches in every one of the team's games asked for, first game first. Stretches that meet are one. */
export function playerShifts(stints: readonly StintRow[], games: ReadonlySet<string>, days: readonly ShiftDay[], player: string, reg: { periods: number; periodMinutes: number }): ShiftGame[] {
    const about = new Map(days.map((d) => [d.id, d])), own = new Map<string, StintRow[]>();
    for (const s of stints) if (String(s.player_id) === player) own.set(String(s.game_id), [...(own.get(String(s.game_id)) ?? []), s]);
    const clock = (left: number) => `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')}`;
    const name = (p: number) => (p > reg.periods ? `OT${p - reg.periods > 1 ? p - reg.periods : ''}` : `${reg.periods === 2 ? 'H' : 'Q'}${p}`);
    return [...games].map((id): ShiftGame => {
        const d = about.get(id), rows = (own.get(id) ?? []).map((s) => {
            const period = Number(s.period), len = period > reg.periods ? OVERTIME : reg.periodMinutes * 60, start = periodStart(period, reg);
            return { period, from: start + len - Number(s.clock_in), to: start + len - Number(s.clock_out), in: Number(s.clock_in), out: Number(s.clock_out) };
        }).filter((r) => r.to > r.from).sort((a, b) => a.from - b.from);
        const bars: { from: number; to: number; period: number; in: number; out: number }[] = [];
        for (const r of rows) {
            const last = bars.at(-1);
            if (last && last.period === r.period && r.from <= last.to) [last.to, last.out] = [Math.max(last.to, r.to), Math.min(last.out, r.out)];
            else bars.push({ ...r });
        }
        return {
            id, date: d?.date ?? null, opponent: d?.opponent ?? null, home: d?.home ?? null, neutral: d?.neutral ?? false, win: d?.win ?? null, started: bars[0]?.from === 0,
            minutes: bars.reduce((n, b) => n + b.to - b.from, 0) / 60, bars: bars.map((b) => ({ from: b.from, to: b.to, label: `${name(b.period)} ${clock(b.in)} to ${clock(b.out)}` })),
        };
    }).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id.localeCompare(b.id));
}
