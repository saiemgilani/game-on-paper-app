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
