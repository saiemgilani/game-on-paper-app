/**
 * The team page's possession breakdown ('bball-possession-breakdown', ACC-2026-0505): how often a team plays in transition,
 * in the half court and on second chances, what each possession is worth, and how it shoots, draws free throws and turns the
 * ball over in each, on both ends. The counts are the producer's split rows for every team (sdv-db situational_team, the
 * Situations section's table); this only divides them and ranks the teams.
 */
/** The shots, free throws and turnovers of the possessions; each is null in a season built before sdv-db carried them. */
type Count = 'fga' | 'fgm' | 'fg3a' | 'fg3m' | 'fta' | 'tov';
export const COUNT_COLUMNS: readonly Count[] = ['fga', 'fgm', 'fg3a', 'fg3m', 'fta', 'tov'];
export type BreakdownRow = {
    team_id: number;
    split: string;
    poss: number;
    opp_poss: number;
    pts: number;
    opp_pts: number;
} & { [K in Count | `opp_${Count}`]?: number | null };

export type RateKey = 'efg' | 'fg3a' | 'ft' | 'tov';
/** `value` null: no attempt, or a rate the situation's own definition decides (NOT_SHOWN); `rank` null too for 3PA rate, a style */
export interface BreakdownRate { value: number | null; rank: number | null }

/** One end of the floor in one situation. `ppp` and `rank` are null with no possession in it. */
export interface BreakdownSide {
    poss: number;
    /** share of the end's possessions, 0 to 1 */
    share: number | null;
    ppp: number | null;
    /** 1 is best: most points scored, or fewest allowed; tied teams share a rank */
    rank: number | null;
}
export interface BreakdownLine {
    key: string; label: string; hover: string; offense: BreakdownSide; defense: BreakdownSide;
    /** absent when the season has no shots, free throws and turnovers by situation */
    rates?: Record<'offense' | 'defense', Record<RateKey, BreakdownRate>>;
}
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

/**
 * Rates left out because the situation's definition sets them: a second chance starts with a miss (or a missed free throw),
 * which its shots count, and a transition possession is one with a quick shot, so it has next to no turnovers. The pros'
 * transition also leaves out a quick foul that college's keeps, so its free throws are left out too.
 */
const NOT_SHOWN: Record<string, readonly RateKey[]> = { second_chance: ['efg', 'fg3a', 'ft'], transition: ['tov'] };
const PRO_NOT_SHOWN: Record<string, readonly RateKey[]> = { ...NOT_SHOWN, transition: ['ft', 'tov'] };

const RATES: Record<RateKey, { value: (n: (c: Count) => number, poss: number) => number | null; better: 1 | -1 | null }> = {
    efg: { value: (n) => ratio(n('fgm') + 0.5 * n('fg3m'), n('fga')), better: 1 },
    fg3a: { value: (n) => ratio(n('fg3a'), n('fga')), better: null },
    ft: { value: (n) => ratio(n('fta'), n('fga')), better: 1 },
    tov: { value: (n, poss) => ratio(n('tov'), poss), better: -1 },
};
export const RATE_KEYS = Object.keys(RATES) as RateKey[];
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

/** One end's rates in one split, each ranked over the split's teams: 1 is the best for the team whose page it is. */
function rates(rows: BreakdownRow[], own: BreakdownRow | undefined, end: 'offense' | 'defense', hidden: readonly RateKey[]): Record<RateKey, BreakdownRate> {
    const prefix = end === 'offense' ? '' : 'opp_';
    const counted = (r: BreakdownRow) => COUNT_COLUMNS.every((c) => r[`${prefix}${c}` as Count] != null);
    const of = (r: BreakdownRow, key: RateKey) => (counted(r) ? RATES[key].value((c) => r[`${prefix}${c}` as Count]!, end === 'offense' ? r.poss : r.opp_poss) : null);
    return Object.fromEntries(RATE_KEYS.map((key) => {
        const value = own && !hidden.includes(key) ? of(own, key) : null;
        const { better } = RATES[key];
        const sign = (better ?? 1) * (end === 'offense' ? 1 : -1);
        const rank = value === null || better === null ? null : 1 + rows.filter((r) => { const v = of(r, key); return v !== null && sign * (v - value) > 0; }).length;
        return [key, { value, rank }];
    })) as Record<RateKey, BreakdownRate>;
}

const OFFENSE = { poss: (r: BreakdownRow) => r.poss, pts: (r: BreakdownRow) => r.pts, sign: -1 };
const DEFENSE = { poss: (r: BreakdownRow) => r.opp_poss, pts: (r: BreakdownRow) => r.opp_pts, sign: 1 };

function side(rows: BreakdownRow[], own: BreakdownRow | undefined, all: BreakdownRow, end: typeof OFFENSE): BreakdownSide {
    const value = (r: BreakdownRow) => (end.poss(r) > 0 ? end.pts(r) / end.poss(r) : null);
    const poss = own ? end.poss(own) : 0;
    const ppp = own ? value(own) : null;
    const better = (v: number | null) => v !== null && ppp !== null && end.sign * (v - ppp) < 0;
    return { poss, share: end.poss(all) > 0 ? poss / end.poss(all) : null, ppp, rank: ppp === null ? null : 1 + rows.filter((r) => better(value(r))).length };
}

/** The team's breakdown from every team's rows; null when the team has none. A split no team has (college second chances in a season not rebuilt) gets no line. */
export function possessionBreakdown(rows: BreakdownRow[], teamId: number, pro: boolean): PossessionBreakdown | null {
    const of = (split: string) => rows.filter((r) => r.split === split);
    const mine = (split: string) => of(split).find((r) => Number(r.team_id) === teamId);
    const all = mine('all');
    if (!all) return null;
    const counted = COUNT_COLUMNS.every((c) => all[c] != null && all[`opp_${c}`] != null);
    const hidden = (split: string) => (pro ? PRO_NOT_SHOWN : NOT_SHOWN)[split] ?? [];
    return {
        teams: of('all').length,
        lines: LINES.filter((l) => of(l.key).length > 0).map((l) => ({
            ...l, offense: side(of(l.key), mine(l.key), all, OFFENSE), defense: side(of(l.key), mine(l.key), all, DEFENSE),
            ...(counted ? { rates: {
                offense: rates(of(l.key), mine(l.key), 'offense', hidden(l.key)), defense: rates(of(l.key), mine(l.key), 'defense', hidden(l.key)),
            } } : {}),
        })),
    };
}
