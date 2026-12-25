/**
 * Game on Paper Pro, the football roster budget ('pro-budget', ACC-2026-0476): the shape of gop-pro's
 * `pro/<season>/budget.json` and the numbers of /pro/budget. The file's pay marks stay on the server: the page prints the
 * viewer's own dollars, shares and counts of players, never a mark or a player's pay.
 */
export const BUDGET_GROUPS = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'DB'] as const;
export type BudgetGroup = typeof BUDGET_GROUPS[number];
export type BudgetTier = 'power' | 'other';
export type BudgetRoom = 'QB' | 'RB' | 'WR' | 'TE' | 'DEF';

export const TIERS: BudgetTier[] = ['power', 'other'];
/** as they read inside a sentence */
export const TIER_NAMES: Record<BudgetTier, string> = { power: 'power conferences', other: 'other FBS conferences' };
export const TIER_LABELS: Record<BudgetTier, string> = { power: 'Power conferences', other: 'Other FBS conferences' };
/** Defenders share one room; plays name no blocker, so the offensive line has none. */
export const BUDGET_ROOMS: { room: BudgetRoom | null; label: string; groups: BudgetGroup[] }[] = [
    { room: 'QB', label: 'Quarterbacks', groups: ['QB'] },
    { room: 'RB', label: 'Running backs', groups: ['RB'] },
    { room: 'WR', label: 'Receivers', groups: ['WR'] },
    { room: 'TE', label: 'Tight ends', groups: ['TE'] },
    { room: 'DEF', label: 'Defense', groups: ['DL', 'LB', 'DB'] },
    { room: null, label: 'Offensive line', groups: ['OL'] },
];

interface GroupPay { group: string; paid: number; share: number; lo: number; hi: number; marks: { p50: number; p75: number; p90: number } }
export interface BudgetTeam {
    team_id: number; team: string; power: boolean
    /** last season's roster: players, and the share of the position's plays that may be leaving against the middle team's */
    groups: Partial<Record<BudgetGroup, { players: number; open: number; usual: number }>>
    rooms: Partial<Record<BudgetRoom, { points: number; rank: number; of: number }>>
}
export interface BudgetDoc {
    season: number; rendered: string
    /** false: no portal board went in, so open spots count only players listed four seasons or more */
    portal: boolean
    pay: { as_of: string; tiers: Record<BudgetTier, { schools: number; groups: GroupPay[] }> }
    /** points a game over a middling room; `lasts` is null when the test did not show that the edge carries over */
    adds: Partial<Record<BudgetRoom, { quarter: number; tenth: number; lasts: number | null; range: [number, number] | null }>>
    teams: BudgetTeam[]
}

export const isBudgetDoc = (raw: unknown): raw is BudgetDoc => {
    const doc = raw as BudgetDoc | null;
    const full = (tier: BudgetTier) => {
        const groups = doc?.pay?.tiers?.[tier]?.groups;
        if (!Array.isArray(groups)) return false;
        return doc!.pay.tiers[tier].schools > 0 && BUDGET_GROUPS.every((g) => groups.some((x) => x?.group === g
            && [x.paid, x.share, x.lo, x.hi, x.marks?.p50, x.marks?.p75, x.marks?.p90].every((n) => n > 0)));
    };
    const teams = Array.isArray(doc?.teams) && doc.teams.every((t) => t && t.team_id && typeof t.team === 'string' && t.groups && t.rooms);
    return teams && typeof doc.adds === 'object' && doc.adds !== null && full('power') && full('other');
};

/** /pro/budget, behind its own flag inside 'pro'. */
export const isProBudgetPath = (path: string): boolean => /^\/pro\/budget(\/|$)/.test(path);

export const BUDGET_MIN = 10_000;
export const BUDGET_MAX = 100_000_000;

/** A typed amount in dollars ("12,000,000", "$12.5m", "800k"), or null when it isn't one from $10,000 to $100 million. */
export function parseAmount(raw: string | null | undefined): number | null {
    const m = /^\$?(\d+(?:\.\d+)?|\.\d+)([mk])?$/i.exec((raw ?? '').replace(/[,\s]/g, ''));
    if (!m) return null;
    const unit = m[2]?.toLowerCase();
    const amount = Math.round(Number(m[1]) * (unit === 'm' ? 1e6 : unit === 'k' ? 1e3 : 1));
    return amount >= BUDGET_MIN && amount <= BUDGET_MAX ? amount : null;
}

export interface Split { shares: Record<BudgetGroup, number>; custom: boolean; /** what the typed percentages added to, when that wasn't 100 */ typed: number | null }

/**
 * The viewer's percentages as shares of one, scaled to add up. The form always sends eight numbers, rounded to one decimal, so a
 * set that is still a level's usual split means "no change": it becomes this level's own, also when the level has just changed.
 */
export function readSplit(typed: Partial<Record<BudgetGroup, string | null>>, doc: BudgetDoc, tier: BudgetTier): Split {
    const usual = usualShares(doc, tier);
    const value = (g: BudgetGroup) => {
        const n = Number((typed[g] ?? '').replace('%', '').trim());
        return Number.isFinite(n) && n > 0 ? Math.min(n, 100) : 0;
    };
    const untouched = (t: BudgetTier) => {
        const shares = usualShares(doc, t);
        return BUDGET_GROUPS.every((g) => Math.abs(value(g) - shares[g] * 100) < 0.0501);
    };
    const sum = BUDGET_GROUPS.reduce((t, g) => t + value(g), 0);
    if (sum <= 0 || TIERS.some(untouched)) return { shares: usual, custom: false, typed: null };
    const shares = Object.fromEntries(BUDGET_GROUPS.map((g) => [g, value(g) / sum])) as Record<BudgetGroup, number>;
    // eight rounded numbers can miss 100 by up to 0.4
    return { shares, custom: true, typed: Math.abs(sum - 100) >= 0.5 ? sum : null };
}

export const usualShares = (doc: BudgetDoc, tier: BudgetTier): Record<BudgetGroup, number> =>
    Object.fromEntries(BUDGET_GROUPS.map((g) => [g, doc.pay.tiers[tier].groups.find((x) => x.group === g)!.share])) as Record<BudgetGroup, number>;

export interface BudgetRow {
    group: BudgetGroup; share: number; dollars: number | null; lo: number; hi: number
    /** paid players at an average school */
    paid: number
    /** whole players the dollars cover at middling, top-quarter and top-tenth pay */
    buys: { middle: number; quarter: number; tenth: number } | null
}

const round = (share: number) => Math.round(share * 100);

export function budgetRows(doc: BudgetDoc, tier: BudgetTier, split: Split, amount: number | null): BudgetRow[] {
    const { schools, groups } = doc.pay.tiers[tier];
    return BUDGET_GROUPS.map((group) => {
        const pay = groups.find((x) => x.group === group)!;
        const share = split.shares[group];
        const dollars = amount === null ? null : amount * share;
        const covers = (mark: number) => Math.floor(dollars! / mark);
        return {
            group, share, dollars, lo: pay.lo, hi: pay.hi, paid: pay.paid / schools,
            buys: dollars === null ? null : { middle: covers(pay.marks.p50), quarter: covers(pay.marks.p75), tenth: covers(pay.marks.p90) },
        };
    });
}

/** Three figures are as fine as a split goes: "$1.63M", "$613K". */
export const usd = (n: number): string => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumSignificantDigits: 3 });
/** "14%", or "11 to 16%" for a range that is wider than its rounding. */
export const shareRange = (lo: number, hi: number): string => (round(lo) === round(hi) ? `${round(lo)}%` : `${round(lo)} to ${round(hi)}%`);
export const signedPoints = (n: number): string => {
    const shown = Math.abs(n).toFixed(1);
    return `${shown === '0.0' ? '' : n > 0 ? '+' : '−'}${shown}`;
};
