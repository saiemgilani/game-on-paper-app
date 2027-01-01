/**
 * Splits without garbage time ('bball-garbage-free'): the league table /<league>/teams/garbage-time and the team page's ?garbage=out, from the producer's
 * situational rows (sdv-py *_situational_*, the 'garbage' and 'all' families). A possession counts where it starts, for the five on the floor
 * then. The ratings are points over possessions; a player's off side is the team's row minus the player's own.
 */
import type { PlayerSituationalRow, SituationalRow, UnitSituationalRow } from '../resources/situational';
import type { UnitLabel } from './lineups';
import type { BreakdownRow } from './possessionBreakdown';

export const GARBAGE_PARAM = 'garbage';
export const GARBAGE_SORTS = ['net', 'off', 'def', 'change', 'efg', 'oppEfg', 'tov', 'oppTov', 'share'] as const;
export type GarbageSort = (typeof GARBAGE_SORTS)[number];
/** The columns where the lowest is the best. */
export const LOW_FIRST: ReadonlySet<GarbageSort> = new Set(['def', 'oppEfg', 'tov']);
export interface GarbageTeam extends Record<GarbageSort, number | null> { team: number }

const per100 = (pts: number, poss: number) => (poss > 0 ? (100 * pts) / poss : null);
const less = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);
const over = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null || b <= 0 ? null : a / b);
const netOf = (r: { pts: number; poss: number; opp_pts: number; opp_poss: number }) => less(per100(r.pts, r.poss), per100(r.opp_pts, r.opp_poss));
/** Null in a season built before the counts were. */
const efg = (fgm: number | null | undefined, fg3m: number | null | undefined, fga: number | null | undefined) => (fgm == null || fg3m == null ? null : over(fgm + 0.5 * fg3m, fga));

/** One row a team with both splits. */
export function garbageTeams(rows: readonly BreakdownRow[]): GarbageTeam[] {
    const all = new Map(rows.filter((r) => r.split === 'all').map((r) => [Number(r.team_id), r]));
    return rows.filter((r) => r.split === 'not_garbage_time').flatMap((r): GarbageTeam[] => {
        const every = all.get(Number(r.team_id));
        if (!every || !r.poss || !r.opp_poss) return [];
        const net = netOf(r);
        return [{
            team: Number(r.team_id), net, off: per100(r.pts, r.poss), def: per100(r.opp_pts, r.opp_poss), change: less(net, netOf(every)),
            efg: efg(r.fgm, r.fg3m, r.fga), oppEfg: efg(r.opp_fgm, r.opp_fg3m, r.opp_fga), tov: over(r.tov, r.poss), oppTov: over(r.opp_tov, r.opp_poss),
            share: 1 - (r.poss + r.opp_poss) / (every.poss + every.opp_poss),
        }];
    });
}

/** Best first; the share of garbage time and the change, which are neither good nor bad, from the largest. */
export const sortGarbageTeams = <T extends GarbageTeam>(rows: readonly T[], sort: GarbageSort): T[] => [...rows].sort((a, b) =>
    Number(a[sort] === null) - Number(b[sort] === null) || (LOW_FIRST.has(sort) ? 1 : -1) * ((a[sort] ?? 0) - (b[sort] ?? 0)) || (b.net ?? 0) - (a.net ?? 0) || a.team - b.team);

export interface Side { minutes: number | null; off: number | null; def: number | null; net: number | null }
export interface GarbageOnOff { id: string; games: number; poss: number; on: Side; offFloor: Side; /** on minus off */ diff: Omit<Side, 'minutes'>; /** the same difference in net rating with garbage time in; null with no such row */ withGarbage: number | null }

type Counts = Pick<SituationalRow, 'minutes' | 'pts' | 'poss' | 'opp_pts' | 'opp_poss'>;
const sideOf = (r: Counts): Side => ({ minutes: r.minutes, off: per100(r.pts, r.poss), def: per100(r.opp_pts, r.opp_poss), net: netOf(r) });
const rest = (team: Counts, player: Counts): Counts => ({ minutes: less(team.minutes, player.minutes), pts: team.pts - player.pts, poss: team.poss - player.poss, opp_pts: team.opp_pts - player.opp_pts, opp_poss: team.opp_poss - player.opp_poss });
const net = (team: Counts, player: Counts) => less(netOf(player), netOf(rest(team, player)));

/** Most minutes on the floor first; [] with no team row. */
export function garbageOnOff(team: readonly SituationalRow[], players: readonly PlayerSituationalRow[], everyPlayer: readonly PlayerSituationalRow[]): GarbageOnOff[] {
    const out = team.find((r) => r.split === 'not_garbage_time'), all = team.find((r) => r.split === 'all');
    if (!out) return [];
    const every = new Map(everyPlayer.map((p) => [String(p.player_id), p]));
    return players.map((p): GarbageOnOff => {
        const on = sideOf(p), offFloor = sideOf(rest(out, p)), same = every.get(String(p.player_id));
        return { id: String(p.player_id), games: p.games, poss: p.poss, on, offFloor, diff: { off: less(on.off, offFloor.off), def: less(on.def, offFloor.def), net: less(on.net, offFloor.net) }, withGarbage: all && same ? net(all, same) : null };
    }).sort((a, b) => (b.on.minutes ?? 0) - (a.on.minutes ?? 0) || a.id.localeCompare(b.id));
}

export interface GarbageUnit { row: UnitSituationalRow; /** its net rating with garbage time in; null when not among the most used */ withGarbage: number | null }
export const garbageUnits = (units: readonly UnitSituationalRow[], everyUnit: readonly UnitSituationalRow[]): GarbageUnit[] => {
    const every = new Map(everyUnit.map((u) => [u.lineup_id, u.net_rtg]));
    return units.map((row) => ({ row, withGarbage: every.get(row.lineup_id) ?? null }));
};

/** The team page's ?garbage=out: `reads` only once it is asked, null when they failed. */
export type GarbageTab = { out: false; reads?: undefined } | { out: true; reads: { players: GarbageOnOff[]; /** player id -> name */ names: Map<string, string>; units: GarbageUnit[]; labels: UnitLabel[] } | null };
