/**
 * The game page's target-share tree ('target-tree' flag, components/game/metrics/TargetTree.astro): one
 * team's targets as two rings, position group inside, receiver outside, each arc sized by its share of
 * the team's targets, plus the target concentration (HHI) of the receivers. A view of rows the processor
 * already sends (usage_box's player_usage and team_usage), so nothing here fetches.
 */
import type { ProcessedBoxScore, ProcessedPlayerUsage } from '../resources/python';
import { teamRows } from './usage';

export interface TreeLeaf {
    id: string | null
    name: string
    /** the ring's label: last name, or initial + last name when two receivers share one */
    label: string
    group: string
    targets: number
    /** EPA summed over his targets; null when a row lacks it (a payload or row built before the rush / target split) */
    targetEpa: number | null
    /** of the team's targets, the unnamed ones included (the usage table's Tgt%) */
    share: number
    a0: number
    a1: number
}

export interface TreeGroup {
    group: string
    targets: number
    share: number
    a0: number
    a1: number
    leaves: TreeLeaf[]
}

export interface TargetTree {
    /** the team's targets: team_usage's count, never fewer than the named receivers' */
    total: number
    /** targets with a receiver row */
    named: number
    /** whether team_usage carried the team's count: false leaves `total` at the named targets */
    totalKnown: boolean
    /** targets the play-by-play names no receiver for: an arc of their own, so the shares match the table */
    unnamed: number
    groups: TreeGroup[]
    /** the remainder arc's angles, when unnamed > 0 */
    rest: { a0: number, a1: number } | null
    /** sum of squared receiver shares of the named targets: 1 when one receiver gets them all */
    hhi: number
}

/** Receiving groups first, the order a depth chart reads; anything else after, then no group. */
const GROUP_ORDER = ['WR', 'TE', 'RB'];
export const NO_GROUP = 'Other';
const groupRank = (g: string) => {
    const i = GROUP_ORDER.indexOf(g);
    return i >= 0 ? i : g === NO_GROUP ? GROUP_ORDER.length + 1 : GROUP_ORDER.length;
};

const START = -Math.PI / 2; // 12 o'clock, then clockwise (SVG's y runs down)
const TAU = 2 * Math.PI;

const SUFFIX = /^(jr|sr|ii|iii|iv|v)\.?$/i;
/** "Chris Brooks Jr." -> "Brooks" */
export function lastName(name: string): string {
    const parts = name.trim().split(/\s+/).filter((p) => !SUFFIX.test(p));
    return parts.length ? parts[parts.length - 1] : name.trim();
}

const count = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/**
 * One team's tree from a box score, or null when no named receiver was targeted
 * (a team that never threw, or a box without the usage sections).
 */
export function buildTargetTree(box: Partial<ProcessedBoxScore> | null | undefined, teamId: string | number): TargetTree | null {
    const rows = teamRows<ProcessedPlayerUsage>(box?.player_usage, teamId)
        .filter((r) => count(r.targets) > 0 && (r.player_id != null || r.player_name != null));
    const named = rows.reduce((s, r) => s + count(r.targets), 0);
    if (named === 0) return null;
    const teamRow = teamRows(box?.team_usage as any[] | undefined, teamId)[0];
    const teamTargets = count(teamRow?.targets);
    const total = Math.max(teamTargets, named);
    // a season box marks a count with a game's missing (seasonUsageBox); a game box has it or not
    const totalKnown = teamTargets > 0 && teamRow?.targets_known !== false;

    const byGroup = new Map<string, ProcessedPlayerUsage[]>();
    for (const r of rows) {
        const g = r.position_group || NO_GROUP;
        byGroup.set(g, [...(byGroup.get(g) ?? []), r]);
    }
    const lastCounts = new Map<string, number>();
    for (const r of rows) {
        const l = lastName(r.player_name ?? '');
        lastCounts.set(l, (lastCounts.get(l) ?? 0) + 1);
    }
    const labelOf = (name: string) => {
        const l = lastName(name);
        return (lastCounts.get(l) ?? 0) > 1 && name.trim().includes(' ') ? `${name.trim()[0]}. ${l}` : l;
    };

    let a = START;
    const groups: TreeGroup[] = [...byGroup.entries()]
        .map(([group, rs]) => ({ group, rs, targets: rs.reduce((s, r) => s + count(r.targets), 0) }))
        .sort((x, y) => groupRank(x.group) - groupRank(y.group) || y.targets - x.targets || x.group.localeCompare(y.group))
        .map(({ group, rs, targets }) => {
            const g0 = a;
            const leaves = [...rs]
                // most targets first; on a tie by name, a nameless receiver last
                .sort((x, y) => count(y.targets) - count(x.targets)
                    || Number(x.player_name == null) - Number(y.player_name == null)
                    || String(x.player_name ?? '').localeCompare(String(y.player_name ?? '')))
                .map((r) => {
                    const t = count(r.targets);
                    const a0 = a;
                    a += (t / total) * TAU;
                    const name = r.player_name ?? 'Unknown';
                    const targetEpa = r.target_epa != null && Number.isFinite(Number(r.target_epa)) ? Number(r.target_epa) : null;
                    return { id: r.player_id, name, label: r.player_name ? labelOf(name) : name, group, targets: t, targetEpa, share: t / total, a0, a1: a };
                });
            return { group, targets, share: targets / total, a0: g0, a1: a, leaves };
        });

    const hhi = rows.reduce((s, r) => s + (count(r.targets) / named) ** 2, 0);
    return {
        total, named, totalKnown, unnamed: total - named, groups,
        rest: total > named ? { a0: a, a1: START + TAU } : null,
        hhi,
    };
}

/** Whether a box draws a tree: a named receiver was targeted. */
export function hasTargetTree(box: Partial<ProcessedBoxScore> | null | undefined, teamId: string | number): boolean {
    return buildTargetTree(box, teamId) !== null;
}

/** The top receiver, for the chart's summary: most targets, the first by name on a tie. */
export function topLeaf(tree: TargetTree): TreeLeaf {
    return tree.groups.flatMap((g) => g.leaves)
        .sort((x, y) => y.targets - x.targets || x.name.localeCompare(y.name))[0];
}

// --- geometry: plain SVG path strings, so the component stays declarative ---

const pt = (r: number, a: number) => `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;

/**
 * An annular sector around the origin from angle a0 to a1 between radii r0 and r1, shrunk by `pad`
 * radians at each end so neighbours read apart without a background-coloured stroke. One path, so a stroked
 * outline (the unnamed-targets arc) has no seam; only an unpadded whole ring is drawn as two halves, since
 * one SVG arc cannot close a full circle.
 */
export function arcPath(r0: number, r1: number, a0: number, a1: number, pad = 0): string {
    const p = Math.min(pad, (a1 - a0) / 4);
    const s = a0 + p, e = a1 - p;
    if (e - s >= TAU - 1e-9) {
        const m = (s + e) / 2;
        return `${arcPath(r0, r1, s, m)} ${arcPath(r0, r1, m, e)}`;
    }
    const large = e - s > Math.PI ? 1 : 0;
    return `M${pt(r1, s)}A${r1} ${r1} 0 ${large} 1 ${pt(r1, e)}L${pt(r0, e)}A${r0} ${r0} 0 ${large} 0 ${pt(r0, s)}Z`;
}

/**
 * A radial label at angle `a`: rotated to point outward, flipped on the left half so it never reads upside
 * down (the d3 radial-tree convention). `transform` goes on the <text>, `anchor` is its text-anchor.
 */
export function radialLabel(r: number, a: number): { transform: string, anchor: 'start' | 'end' } {
    const deg = (a * 180) / Math.PI;
    const left = Math.cos(a) < 0;
    return { transform: `rotate(${deg.toFixed(2)}) translate(${r},0)${left ? ' rotate(180)' : ''}`, anchor: left ? 'end' : 'start' };
}

/** The point at the middle of an arc, for a horizontal label inside a ring. */
export function arcMid(r: number, a0: number, a1: number): { x: number, y: number } {
    const m = (a0 + a1) / 2;
    return { x: Number((r * Math.cos(m)).toFixed(2)), y: Number((r * Math.sin(m)).toFixed(2)) };
}
