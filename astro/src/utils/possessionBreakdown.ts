/**
 * The team page's possession breakdown ('bball-possession-breakdown', ACC-2026-0505): how often a team plays in transition,
 * in the half court and (the pros) on second chances, and what each possession is worth, on both ends. The counts are the
 * producer's split rows for every team (sdv-db situational_team, the Situations section's table); this only divides them
 * and ranks the teams.
 */
export interface BreakdownRow {
    team_id: number;
    split: string;
    poss: number;
    opp_poss: number;
    pts: number;
    opp_pts: number;
}

/** One end of the floor in one situation. `ppp` and `rank` are null with no possession in it. */
export interface BreakdownSide {
    poss: number;
    /** share of the end's possessions, 0 to 1 */
    share: number | null;
    ppp: number | null;
    /** 1 is best: most points scored, or fewest allowed; tied teams share a rank */
    rank: number | null;
}
export interface BreakdownLine { key: string; label: string; hover: string; offense: BreakdownSide; defense: BreakdownSide }
export interface PossessionBreakdown {
    lines: BreakdownLine[];
    /** the teams the ranks are over */
    teams: number;
}

const LINES = [
    { key: 'all', label: 'All', hover: 'Every possession' },
    { key: 'half_court', label: 'Half court', hover: 'Possessions against a set defense' },
    { key: 'transition', label: 'Transition', hover: 'Transition possessions' },
    { key: 'second_chance', label: 'Second chance', hover: 'Possessions with an offensive rebound, transition and half court alike' },
] as const;

const OFFENSE = { poss: (r: BreakdownRow) => r.poss, pts: (r: BreakdownRow) => r.pts, sign: -1 };
const DEFENSE = { poss: (r: BreakdownRow) => r.opp_poss, pts: (r: BreakdownRow) => r.opp_pts, sign: 1 };

function side(rows: BreakdownRow[], own: BreakdownRow | undefined, all: BreakdownRow, end: typeof OFFENSE): BreakdownSide {
    const value = (r: BreakdownRow) => (end.poss(r) > 0 ? end.pts(r) / end.poss(r) : null);
    const poss = own ? end.poss(own) : 0;
    const ppp = own ? value(own) : null;
    const better = (v: number | null) => v !== null && ppp !== null && end.sign * (v - ppp) < 0;
    return { poss, share: end.poss(all) > 0 ? poss / end.poss(all) : null, ppp, rank: ppp === null ? null : 1 + rows.filter((r) => better(value(r))).length };
}

/** The team's breakdown from every team's rows; null when the team has none. A split no team has (college second chances) gets no line. */
export function possessionBreakdown(rows: BreakdownRow[], teamId: number): PossessionBreakdown | null {
    const of = (split: string) => rows.filter((r) => r.split === split);
    const mine = (split: string) => of(split).find((r) => Number(r.team_id) === teamId);
    const all = mine('all');
    if (!all) return null;
    return {
        teams: of('all').length,
        lines: LINES.filter((l) => of(l.key).length > 0).map((l) => ({
            ...l, offense: side(of(l.key), mine(l.key), all, OFFENSE), defense: side(of(l.key), mine(l.key), all, DEFENSE),
        })),
    };
}
