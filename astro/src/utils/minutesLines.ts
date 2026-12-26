// The minutes box's page half (utils/minutesBox.ts packs the game): the reader's minutes added up. The page's script imports this
// file, so it imports only roundNumber's module, which imports nothing.
import { roundNumber } from './numberDisplay';

export const MINUTES_STATS = ['pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta'] as const;
export type MinutesStat = (typeof MINUTES_STATS)[number];
export type Counts = Record<MinutesStat, number>;

export interface MinutesPlayer { id: string; side: 'away' | 'home'; name: string; short: string; position: string | null }
/** One minute of the game: its period (1-based) and the clock it starts and ends on, in seconds left in the period. */
export interface MinuteSlot { period: number; from: number; to: number }
export interface MinutesPack {
    players: MinutesPlayer[]
    minutes: MinuteSlot[]
    /** [minute, player, stat, amount] */
    counts: [number, number, number, number][]
    /** each player's stretches on the floor, in seconds since the tip; null: their stints are not mapped */
    floor: ([number, number][] | null)[]
}
export interface MinutesLine extends Counts { player: number; seconds: number | null }

/** Each player's line over the minutes `from` to `to` (both included); players with no time and nothing counted are left out. */
export function minutesLines(pack: MinutesPack, from: number, to: number): MinutesLine[] {
    const lines = pack.players.map((_, player): MinutesLine => ({ player, seconds: null, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, tov: 0, pf: 0, fgm: 0, fga: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0 }));
    for (const [minute, player, stat, n] of pack.counts) if (minute >= from && minute <= to) lines[player][MINUTES_STATS[stat]] += n;
    let start = 0, end = 0;
    pack.minutes.forEach((m, i) => {
        if (i < from) start += m.from - m.to;
        if (i <= to) end += m.from - m.to;
    });
    lines.forEach((line, i) => {
        const floor = pack.floor[i];
        if (floor) line.seconds = floor.reduce((t, [on, off]) => t + Math.max(0, Math.min(off, end) - Math.max(on, start)), 0);
    });
    return lines.filter((l) => (l.seconds ?? 0) > 0 || MINUTES_STATS.some((s) => l[s] > 0));
}

/** The line's cells as the box shows them, minutes first. */
export function minutesCells(l: MinutesLine): string[] {
    const attempts = 2 * (l.fga + 0.44 * l.fta);
    return [
        l.seconds == null ? '–' : roundNumber(l.seconds / 60, 1, 1),
        ...[l.pts, l.reb, l.ast, l.stl, l.blk, l.tov, l.pf].map(String),
        `${l.fgm}-${l.fga}`, `${l.fg3m}-${l.fg3a}`, `${l.ftm}-${l.fta}`,
        attempts > 0 ? `${roundNumber((l.pts / attempts) * 100, 1, 1)}%` : '–',
    ];
}
/** 'M:SS' left in the period. */
export const minuteClock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
