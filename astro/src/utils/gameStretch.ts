// A stretch of a game (ACC-2026-0717, 'bball-game-stretch'): the score, the shots and the lineups for the minutes the reader picks, beside the
// player lines utils/minutesLines.ts adds up. utils/gameStretchPack.ts packs them on the server; the page's script imports this file, so it imports
// only minutesLines.
import { minutesLines, type MinutesPack } from './minutesLines';

/** A score: the minute it counts in, its second since the tip, its side (0 away, 1 home) and its points. */
export type StretchScore = [minute: number, t: number, side: 0 | 1, pts: number];
export interface StretchTotal { start: number; pts: number; fgm: number; fga: number; fg3m: number; fg3a: number; ftm: number; fta: number }
/** Five players (their places in the pack) and what happened while they were on the floor together. */
export interface StretchUnit { side: 'away' | 'home'; players: number[]; seconds: number; pts: number; against: number }

const SIDES = ['away', 'home'] as const;

/** Both teams over the minutes `from` to `to` (both included), from the same counts as the player lines. */
export function stretchTotals(pack: MinutesPack, from: number, to: number): Record<'away' | 'home', StretchTotal> {
    const blank = (): StretchTotal => ({ start: 0, pts: 0, fgm: 0, fga: 0, fg3m: 0, fg3a: 0, ftm: 0, fta: 0 });
    const out = { away: blank(), home: blank() };
    for (const l of minutesLines(pack, from, to)) {
        const t = out[pack.players[l.player].side];
        for (const k of ['pts', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta'] as const) t[k] += l[k];
    }
    if (from > 0) for (const l of minutesLines(pack, 0, from - 1)) out[pack.players[l.player].side].start += l.pts;
    return out;
}

/** The seconds since the tip that minutes `from` to `to` cover. */
export function stretchSpan(pack: MinutesPack, from: number, to: number): [number, number] {
    let start = 0, end = 0;
    pack.minutes.forEach((m, i) => {
        if (i < from) start += m.from - m.to;
        if (i <= to) end += m.from - m.to;
    });
    return [start, end];
}

/**
 * The five-man units of the stretch, most time first. A score at the second of a substitution goes to the five who were on the floor before
 * it: free throws after a foul are shot with the clock stopped. One before the tip goes to the starters. Seconds without five known players on a side are left out.
 */
export function stretchUnits(pack: MinutesPack, scores: readonly StretchScore[], from: number, to: number): StretchUnit[] {
    const [start, end] = stretchSpan(pack, from, to);
    const picked = scores.filter(([minute]) => minute >= from && minute <= to);
    return SIDES.flatMap((side, s) => {
        const mine = pack.players.flatMap((p, i) => (p.side === side && pack.floor[i] ? [{ i, floor: pack.floor[i]! }] : []));
        const cuts = [...new Set(mine.flatMap((p) => p.floor.flat()))].sort((a, b) => a - b);
        const units = new Map<string, StretchUnit>();
        for (let c = 1; c < cuts.length; c++) {
            const [a, b] = [cuts[c - 1], cuts[c]];
            const seconds = Math.max(0, Math.min(b, end) - Math.max(a, start));
            const inside = picked.filter(([, t]) => (t > a || (a === 0 && t === 0)) && t <= b);
            if (!seconds && !inside.length) continue;
            const players = mine.filter((p) => p.floor.some(([on, off]) => on <= a && off >= b)).map((p) => p.i);
            if (players.length !== 5) continue;
            const key = players.join();
            const u = units.get(key) ?? { side, players, seconds: 0, pts: 0, against: 0 };
            u.seconds += seconds;
            for (const [, , by, pts] of inside) { if (by === s) u.pts += pts; else u.against += pts; }
            units.set(key, u);
        }
        return [...units.values()].sort((a, b) => b.seconds - a.seconds || b.pts - b.against - (a.pts - a.against));
    });
}

/** The team row's cells: score before, points, score after, FG, 3PT, FT. */
export const totalCells = (t: StretchTotal): string[] => [String(t.start), String(t.pts), String(t.start + t.pts), `${t.fgm}-${t.fga}`, `${t.fg3m}-${t.fg3a}`, `${t.ftm}-${t.fta}`];

/** The lineup row's cells: the five names, minutes, points for and against, and the difference. */
export function unitCells(pack: MinutesPack, u: StretchUnit): string[] {
    const diff = u.pts - u.against;
    return [u.players.map((i) => pack.players[i].short).join(', '), clock(u.seconds), `${u.pts}-${u.against}`, diff > 0 ? `+${diff}` : diff < 0 ? `−${-diff}` : '0'];
}
const clock = (seconds: number): string => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;

/** "Q4 5:00 to Q4 0:00: ORL 18, TOR 12"; the two labels are the selects' own. */
export const stretchLine = (start: string, end: string, whole: boolean, away: [string, number], home: [string, number]): string =>
    `${whole ? 'The whole game' : `${start} to ${end}`}: ${away[0]} ${away[1]}, ${home[0]} ${home[1]}`;
/** Lineup rows a side. */
export const UNIT_ROWS = 5;
