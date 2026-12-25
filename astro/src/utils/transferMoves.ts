/**
 * One team's transfers by name, in and out, with what each did the season before the move and the season after it (/transfers?team=,
 * 'cfb-transfer-players'). The same rosters and season totals as utils/transferClasses.ts, so its counts are that page's.
 */
import { ALL_STAR_TEAM_IDS } from './cfbPlayerCareer';
import type { ClassRosterRow, ClassStat, ClassStats } from './transferClasses';

export interface NamedRosterRow extends ClassRosterRow { full_name: string | null; position_abbreviation: string | null }
export type MoveLine = Record<ClassStat, number>;
export interface TransferMove {
    id: string; name: string; position: string;
    /** the other team: where the player came from, or went. More than one when the rosters list two */
    teams: number[];
    /** null at a school outside the FBS: its box scores are not all on record */
    before: MoveLine | null; after: MoveLine | null;
    /** the stat that says most about the role, from both seasons */
    main: ClassStat;
}
export interface TransferMoves { into: TransferMove[]; out: TransferMove[] }
const STATS: ClassStat[] = ['touches', 'dropbacks', 'tackles'];

/** What each player did for each team, by `player:team`. */
export function usageLines(stats: ClassStats): Map<string, MoveLine> {
    const out = new Map<string, MoveLine>();
    for (const stat of STATS) for (const r of stats[stat]) {
        const key = `${r.player}:${r.team}`;
        if (!out.has(key)) out.set(key, { touches: 0, dropbacks: 0, tackles: 0 });
        out.get(key)![stat] += r.value;
    }
    return out;
}

/**
 * `before` and `now` hold every roster of the two seasons; `named` the picked team's rows of both, which carry the names. A player counts
 * once, against every other team that listed him. `fbs` holds each season's FBS teams.
 */
export function transferMoves(
    team: number, rosters: { before: readonly ClassRosterRow[]; now: readonly ClassRosterRow[] }, named: readonly NamedRosterRow[],
    stats: { before: ClassStats; now: ClassStats }, fbs: { before: ReadonlySet<number>; now: ReadonlySet<number> },
): TransferMoves {
    const byPlayer = (rows: readonly ClassRosterRow[]) => {
        const out = new Map<number, Set<number>>();
        for (const r of rows) {
            const id = Number(r.athlete_id), at = Number(r.team_id);
            if (id > 0 && at > 0 && !ALL_STAR_TEAM_IDS.includes(at)) out.set(id, (out.get(id) ?? new Set()).add(at));
        }
        return out;
    };
    const [before, now] = [byPlayer(rosters.before), byPlayer(rosters.now)];
    const names = new Map(named.map((r) => [Number(r.athlete_id), r]));
    const [was, is] = [usageLines(stats.before), usageLines(stats.now)];
    const none: MoveLine = { touches: 0, dropbacks: 0, tackles: 0 };
    const sum = (lines: ReadonlyMap<string, MoveLine>, id: number, teams: readonly number[], kept: ReadonlySet<number>): MoveLine | null => {
        const known = teams.filter((t) => kept.has(t));
        return known.length ? known.reduce((all, t) => {
            const l = lines.get(`${id}:${t}`) ?? none;
            return { touches: all.touches + l.touches, dropbacks: all.dropbacks + l.dropbacks, tackles: all.tackles + l.tackles };
        }, none) : null;
    };
    const both = (m: Pick<TransferMove, 'before' | 'after'>, stat: ClassStat) => (m.before?.[stat] ?? 0) + (m.after?.[stat] ?? 0);
    const move = (id: number, from: readonly number[], to: readonly number[], other: readonly number[]): TransferMove => {
        const lines = { before: sum(was, id, from, fbs.before), after: sum(is, id, to, fbs.now) }, n = names.get(id);
        // a passer's few carries say less than his dropbacks
        const main = [...STATS].sort((x, y) => both(lines, y) - both(lines, x))[0];
        return { id: String(id), name: n?.full_name ?? '', position: n?.position_abbreviation ?? '', teams: [...other], ...lines, main };
    };
    const into: TransferMove[] = [], out: TransferMove[] = [];
    for (const [id, on] of now) {
        const from = before.get(id);
        if (!from) continue;
        if (on.has(team) && !from.has(team)) into.push(move(id, [...from], [team], [...from]));
        if (from.has(team) && !on.has(team)) out.push(move(id, [team], [...on], [...on]));
    }
    const order = (a: TransferMove, b: TransferMove) => both(b, b.main) - both(a, a.main) || a.name.localeCompare(b.name);
    return { into: into.sort(order), out: out.sort(order) };
}
