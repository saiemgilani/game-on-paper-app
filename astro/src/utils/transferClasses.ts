/**
 * How a season's transfers turned out ('cfb-transfer-classes'): everyone on an FBS roster who was on another Division I roster the season
 * before, the share of their new team's touches, dropbacks and tackles they took, whether they came back, and how often a player with a
 * big role kept one after moving, beside the players who stayed. Counts and shares only: no player is named here.
 */
import { ALL_STAR_TEAM_IDS } from './cfbPlayerCareer';

export const CLASS_FIRST_SEASON = 2015;
/** Before this too many tackles name nobody (ACC-2026-0621). */
export const TACKLES_FIRST_SEASON = 2023;

export interface ClassRosterRow { athlete_id: string | number | null; team_id: string | number | null }
export type ClassStat = 'touches' | 'dropbacks' | 'tackles';
/** One player's season for one team. */
export interface ClassStatRow { player: number; team: number; value: number }
export type ClassStats = Record<ClassStat, ClassStatRow[]>;

/** A big role: about four touches a game, eight dropbacks or two and a half tackles over a season. */
export const ROLES: readonly { stat: ClassStat; title: string; min: number; unit: string }[] = [
    { stat: 'dropbacks', title: 'Passers', min: 100, unit: 'dropbacks' },
    { stat: 'touches', title: 'Runners and Receivers', min: 50, unit: 'touches' },
    { stat: 'tackles', title: 'Tacklers', min: 30, unit: 'tackles' },
];

export interface ClassTeam {
    id: number; name: string;
    /** transfers in, and those with a touch, dropback or tackle for the team */
    players: number; used: number;
    /** the class's share of the team's total, null when the team has none */
    touches: number | null; dropbacks: number | null; tackles: number | null;
    /** of the class, on the same roster the next season; null until that season has rosters */
    back: number | null;
}
export interface Kept { kept: number; of: number }
export interface RoleKept { title: string; min: number; unit: string; moved: Kept; stayed: Kept }
export interface TransferClasses {
    /** teams with a transfer in, and every FBS team of the season */
    teams: ClassTeam[]; fbs: number; players: number; used: number;
    /** the next season: with the same team, with another Division I team, on no roster */
    next: { back: number; moved: number; gone: number } | null;
    roles: RoleKept[];
}

type Rosters = Map<number, Set<number>>;
function byPlayer(rows: readonly ClassRosterRow[]): Rosters {
    const out: Rosters = new Map();
    for (const r of rows) {
        const id = Number(r.athlete_id), team = Number(r.team_id);
        if (!(id > 0) || !(team > 0) || ALL_STAR_TEAM_IDS.includes(team)) continue;
        out.set(id, (out.get(id) ?? new Set()).add(team));
    }
    return out;
}
const key = (player: number, team: number) => `${player}:${team}`;

export function transferClasses(
    season: number, teams: readonly { team_id: number; name: string }[],
    rosters: { before: readonly ClassRosterRow[]; now: readonly ClassRosterRow[]; next: readonly ClassRosterRow[] | null },
    stats: { before: ClassStats; now: ClassStats },
): TransferClasses | null {
    const before = byPlayer(rosters.before), now = byPlayer(rosters.now), next = rosters.next && byPlayer(rosters.next);
    const fbs = new Map(teams.map((t) => [t.team_id, t.name]));
    const classes = new Map<number, number[]>([...fbs.keys()].map((id) => [id, []]));
    const moved = new Set<string>(), stayed = new Set<string>();
    for (const [player, on] of now) {
        const from = before.get(player);
        if (!from) continue;
        for (const team of on) {
            if (!fbs.has(team)) continue;
            if (from.has(team)) stayed.add(key(player, team));
            else { moved.add(key(player, team)); classes.get(team)!.push(player); }
        }
    }
    if (!moved.size) return null;

    const used = new Set<string>();
    const share: Record<ClassStat, Map<number, { all: number; ours: number }>> = { touches: new Map(), dropbacks: new Map(), tackles: new Map() };
    for (const { stat } of ROLES) for (const r of stats.now[stat]) {
        // an id below zero is the team itself
        if (!(r.player > 0) || !(r.value > 0) || !fbs.has(r.team)) continue;
        const t = share[stat].get(r.team) ?? { all: 0, ours: 0 }, mine = moved.has(key(r.player, r.team));
        share[stat].set(r.team, t);
        t.all += r.value;
        if (mine) { t.ours += r.value; used.add(key(r.player, r.team)); }
    }
    const shareOf = (stat: ClassStat, team: number) => { const t = share[stat].get(team); return t ? t.ours / t.all : null; };
    const tally = { back: 0, moved: 0, gone: 0 };
    const out = [...classes].filter(([, players]) => players.length).map(([id, players]): ClassTeam => {
        let back = 0;
        for (const p of next ? players : []) {
            const on = next!.get(p);
            if (on?.has(id)) back++;
            tally[on?.has(id) ? 'back' : on ? 'moved' : 'gone']++;
        }
        return {
            id, name: fbs.get(id)!, players: players.length, used: players.filter((p) => used.has(key(p, id))).length,
            touches: shareOf('touches', id), dropbacks: shareOf('dropbacks', id), tackles: season >= TACKLES_FIRST_SEASON ? shareOf('tackles', id) : null,
            back: next ? back : null,
        };
    });

    const roles = ROLES.filter((r) => r.stat !== 'tackles' || season > TACKLES_FIRST_SEASON).map(({ stat, title, min, unit }): RoleKept => {
        const big = new Set(stats.before[stat].filter((r) => r.player > 0 && r.value >= min).map((r) => r.player));
        const still = new Set(stats.now[stat].filter((r) => r.value >= min).map((r) => key(r.player, r.team)));
        const count = (group: Set<string>): Kept => {
            const of = [...group].filter((k) => big.has(Number(k.split(':')[0])));
            return { of: of.length, kept: of.filter((k) => still.has(k)).length };
        };
        return { title, min, unit, moved: count(moved), stayed: count(stayed) };
    });
    return { teams: out, fbs: fbs.size, players: moved.size, used: used.size, next: next && tally, roles };
}

export const CLASS_SORTS = ['players', 'touches', 'dropbacks', 'tackles', 'back'] as const;
export type ClassSort = typeof CLASS_SORTS[number];
export const classSorts = (season: number, next: boolean): ClassSort[] =>
    CLASS_SORTS.filter((s) => (s !== 'tackles' || season >= TACKLES_FIRST_SEASON) && (s !== 'back' || next));
export const classSort = (raw: string | null, sorts: readonly ClassSort[]): ClassSort => sorts.find((s) => s === raw) ?? 'players';
/** The share of a class that came back. */
export const backShare = (t: ClassTeam): number | null => (t.back === null ? null : t.back / t.players);
export function sortClasses(teams: readonly ClassTeam[], sort: ClassSort): ClassTeam[] {
    const value = (t: ClassTeam) => (sort === 'back' ? backShare(t) : t[sort]) ?? -1;
    return [...teams].sort((a, b) => value(b) - value(a) || b.players - a.players || a.name.localeCompare(b.name));
}
