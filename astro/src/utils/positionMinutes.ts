/**
 * Who plays a team's minutes at each position ('bball-rotation-minutes', ACC-2026-0521). No source says where a player played, so it is estimated: the five
 * on the floor in every stretch are lined up guards first, then forwards, then centers, each group by height, and take the spots from point guard to
 * center in that order; of the first two, the one who assists more is the point guard. Against ESPN's NBA depth charts of December 25, 2026, 60% of
 * minutes were at the listed spot and 92% there or one spot over.
 */
import type { StintRow } from './rotationMinutes';

export const SPOTS = ['PG', 'SG', 'SF', 'PF', 'C'] as const;
export const SPOT_NAMES = ['point guard', 'shooting guard', 'small forward', 'power forward', 'center'] as const;
/** `assists`: any rate that sorts passers */
export interface Build { position: string | null; height: number | null; assists: number | null }
export interface SpotPlayer { id: string; name: string; /** minutes at each spot, in all games counted, scaled up for the time without exactly five players listed */ minutes: number[]; /** of the team's minutes at that spot, 0 to 1 */ share: number[]; total: number }
export interface SpotMinutes { players: SpotPlayer[]; more: number; /** the share of the time on the clock with exactly five players listed, 0 to 1: the rest is taken to split the same way */ covered: number }

/** Below this share at every spot a player is left to the count of the rest. */
const FLOOR = 0.02;
/** Of the players' time, the least that must be by players with a position and a height: older seasons list too few to line anyone up. */
const KNOWN = 0.9;
const GROUP: Record<string, number> = { G: 0, PG: 0, SG: 0, F: 1, SF: 1, PF: 1, C: 2 };
/** "G-F" is a guard first; no listing sorts with the forwards. */
const group = (position: string | null) => GROUP[(position ?? '').split('-')[0].toUpperCase()] ?? 1;
/** 6-10, 6' 10" or plain inches. */
export function inches(height: unknown): number | null {
    if (typeof height === 'number') return height > 0 ? height : null;
    const m = /^\s*(\d)\s*(?:-|')\s*(\d{1,2})/.exec(String(height ?? ''));
    return m ? Number(m[1]) * 12 + Number(m[2]) : null;
}

/** The five from point guard to center. */
export function lineUp(five: readonly string[], builds: ReadonlyMap<string, Build>): string[] {
    const known = five.flatMap((id) => builds.get(id)?.height ?? []), middle = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
    const of = (id: string) => ({ group: group(builds.get(id)?.position ?? null), height: builds.get(id)?.height ?? middle, assists: builds.get(id)?.assists ?? 0 });
    const out = [...five].sort((a, b) => of(a).group - of(b).group || of(a).height - of(b).height || a.localeCompare(b));
    if (of(out[1]).assists > of(out[0]).assists) [out[0], out[1]] = [out[1], out[0]];
    return out;
}

/** Null: no stretch in these games has five players, or too few of them have a position and a height. */
export function spotMinutes(stints: readonly StintRow[], games: ReadonlySet<string>, names: ReadonlyMap<string, string>, builds: ReadonlyMap<string, Build>): SpotMinutes | null {
    const periods = new Map<string, StintRow[]>(), seconds = new Map<string, number[]>();
    for (const s of stints) if (games.has(String(s.game_id))) { const k = `${s.game_id}|${s.period}`, own = periods.get(k); if (own) own.push(s); else periods.set(k, [s]); }
    let five = 0, all = 0;
    for (const rows of periods.values()) {
        // clocks run down: every time someone comes or goes starts a new stretch
        const marks = [...new Set(rows.flatMap((r) => [Number(r.clock_in), Number(r.clock_out)]))].sort((a, b) => b - a);
        for (let i = 1; i < marks.length; i++) {
            const [from, to] = [marks[i - 1], marks[i]], on = [...new Set(rows.filter((r) => Number(r.clock_in) >= from && Number(r.clock_out) <= to).map((r) => String(r.player_id)))];
            all += from - to;
            if (on.length !== SPOTS.length) continue;
            five += from - to;
            lineUp(on, builds).forEach((id, spot) => { const own = seconds.get(id) ?? [0, 0, 0, 0, 0]; own[spot] += from - to; seconds.set(id, own); });
        }
    }
    if (!five) return null;
    let known = 0;
    for (const [id, s] of seconds) { const b = builds.get(id); if (b?.position && b.height !== null) known += s.reduce((a, b) => a + b, 0); }
    if (known < KNOWN * SPOTS.length * five) return null;
    const minutes = all / five / 60;
    const people = [...seconds].map(([id, s]): SpotPlayer => ({ id, name: names.get(id) ?? `#${id}`, minutes: s.map((v) => v * minutes), share: s.map((v) => v / five), total: s.reduce((a, b) => a + b, 0) * minutes }));
    const players = people.filter((p) => p.share.some((v) => v >= FLOOR));
    // from the smallest spots to the biggest, by where most of a player's minutes were
    const main = (p: SpotPlayer) => p.share.indexOf(Math.max(...p.share));
    return { players: players.sort((a, b) => main(a) - main(b) || b.total - a.total), more: people.length - players.length, covered: five / all };
}
