/**
 * The playoff page's Best x Most Deserving board ('cfb-best-deserving'): each FBS team's points rating (Best) against
 * its wins above the bubble (Most Deserving), from static/cfb_best_deserving.json (scripts/update_best_deserving.py).
 * Both axes are standardized over the board's teams and drawn on one scale, so a cut line at 45 degrees weighs them
 * equally. The line keeps the `n` teams with the highest `w * z(deserving) + (1 - w) * z(best)` above it.
 */

export interface BoardTeam {
    team_id: string
    /** points per game against an average FBS team, neutral field */
    best: number
    /** wins minus the 12th-best FBS team's expected wins on the same schedule */
    deserving: number
    record: [number, number]
}

export interface Board {
    season: number
    /** games before this day count */
    as_of: string
    /** the Eastern day of the last game counted (older snapshots lack it) */
    through?: string
    teams: BoardTeam[]
}

/** A team on the standardized scale. */
export interface ZTeam { team_id: string, x: number, y: number }

/** The bubble team Most Deserving is measured against, and the size of the field through 2026. */
export const BOARD_SIZE = 12;

const meanSd = (v: number[]) => {
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return { m, sd: Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1 };
};

/** Each team's z-scores (x = Best, y = Most Deserving) and the scales, to put raw-unit ticks on the axes. */
export function standardize(teams: BoardTeam[]) {
    const b = meanSd(teams.map((t) => t.best));
    const d = meanSd(teams.map((t) => t.deserving));
    return {
        best: b,
        deserving: d,
        z: teams.map((t): ZTeam => ({ team_id: t.team_id, x: (t.best - b.m) / b.sd, y: (t.deserving - d.m) / d.sd })),
    };
}

/**
 * The cut at weight `w` on Most Deserving (0 = Best only, 1 = Most Deserving only): the `n` best by the weighted score
 * and the line between the n-th and (n+1)-th scores. Ties at the cut keep their order in `z`.
 */
export function cutAt(z: ZTeam[], w: number, n = BOARD_SIZE): { inIds: Set<string>, t: number } {
    const scored = z.map((p) => ({ id: p.team_id, s: w * p.y + (1 - w) * p.x })).sort((a, b) => b.s - a.s);
    const k = Math.min(n, scored.length);
    const t = k === 0 ? 0 : k === scored.length ? scored[k - 1].s - 0.05 : (scored[k - 1].s + scored[k].s) / 2;
    return { inIds: new Set(scored.slice(0, k).map((p) => p.id)), t };
}

/** The cut line `w * y + (1 - w) * x = t` clipped to the square [lo, hi]^2, as two points (null when it misses). */
export function cutSegment(w: number, t: number, lo: number, hi: number): [[number, number], [number, number]] | null {
    const pts: [number, number][] = [];
    const add = (x: number, y: number) => {
        if (x >= lo - 1e-9 && x <= hi + 1e-9 && y >= lo - 1e-9 && y <= hi + 1e-9
            && !pts.some(([px, py]) => Math.abs(px - x) < 1e-9 && Math.abs(py - y) < 1e-9)) pts.push([x, y]);
    };
    if (w > 0) for (const x of [lo, hi]) add(x, (t - (1 - w) * x) / w);
    if (w < 1) for (const y of [lo, hi]) add((t - w * y) / (1 - w), y);
    return pts.length >= 2 ? [pts[0], pts[1]] : null;
}

/** The weight a slider position (0-100, percent on Most Deserving) stands for. */
export const weightOf = (pct: number) => Math.min(100, Math.max(0, pct)) / 100;

/** One line on how the cut compares with the field: `outside` teams above the line are not in it. */
export const cutSummary = (outside: number, fieldName: string) => outside === 0
    ? `The line keeps exactly ${fieldName}.`
    : `${outside} team${outside === 1 ? '' : 's'} above the line ${outside === 1 ? 'is' : 'are'} not in ${fieldName}.`;

/** A team's Best and Most Deserving side by side ('cfb-best-deserving-cards'), each with its rank among the board's teams. */
export interface DualCard extends BoardTeam { bestRank: number, deservingRank: number }

/**
 * The `n` teams with the highest blend at equal weight (the board's default cut, in its order), each with its rank on
 * either axis among `teams`: 1 is the highest, and teams tied on a value as the board prints it (2 decimals) share its rank.
 */
export function dualCards(teams: BoardTeam[], n: number): DualCard[] {
    const blend = new Map(standardize(teams).z.map((p) => [p.team_id, p.x + p.y]));
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const rankIn = (all: number[], v: number) => 1 + all.filter((x) => r2(x) > r2(v)).length;
    const [best, deserving] = [teams.map((t) => t.best), teams.map((t) => t.deserving)];
    return [...teams].sort((a, b) => blend.get(b.team_id)! - blend.get(a.team_id)!).slice(0, n)
        .map((t) => ({ ...t, bestRank: rankIn(best, t.best), deservingRank: rankIn(deserving, t.deserving) }));
}
