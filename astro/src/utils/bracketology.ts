/**
 * The pure steps of /<mbb|wbb>/bracketology (BB-G22): which snapshot day the page shows, the bubble groups, and the
 * projected field laid out as a bracket. Nothing here computes a rank, a percentile or a probability: those are the
 * producer's columns (resources/bracketology.ts). The page reads, orders and formats.
 */

/** One daily snapshot: the season (END year) and the producer's cut, a YYYY-MM-DD day (games strictly before it count). */
export interface Snapshot { season: number; as_of_date: string }

export interface SnapshotPick {
    /** null: no snapshot at all (an explicit season with none, or a Data API with none) */
    snapshot: Snapshot | null;
    /** the season the page is about: the requested one, else the snapshot's */
    season: number;
    /** true when the current season has no snapshot yet and the page shows the latest season that has one */
    fallback: boolean;
}

/**
 * The college season a day belongs to (END year): August on is next year's season. Opening night is in November and
 * the title game in early April, so the boundary only has to fall in the summer.
 */
export function collegeSeasonOf(day: Date): number {
    return day.getUTCMonth() >= 7 ? day.getUTCFullYear() + 1 : day.getUTCFullYear();
}

/**
 * The snapshot the page shows. An explicit `?season=` reads that season's latest day and never falls back (its empty
 * state names it). Otherwise the current season's latest day; and when the current season has none yet (the
 * producer skips a season whose first game is still ahead), the latest day of any season, flagged as a fallback.
 */
export async function pickSnapshot(
    requested: number | null,
    current: number,
    latest: (season?: number) => Promise<Snapshot | null>,
): Promise<SnapshotPick> {
    if (requested != null && requested !== current) {
        return { snapshot: await latest(requested), season: requested, fallback: false };
    }
    const own = await latest(current);
    if (own) return { snapshot: own, season: current, fallback: false };
    const any = await latest();
    return any ? { snapshot: any, season: any.season, fallback: any.season !== current } : { snapshot: null, season: current, fallback: false };
}

const BUBBLE_GROUPS = [
    { key: 'last_four_byes', label: 'Last four byes' },
    { key: 'last_four_in', label: 'Last four in' },
    { key: 'first_four_out', label: 'First four out' },
    { key: 'next_four_out', label: 'Next four out' },
] as const;

/** The producer's bubble labels as four groups in bubble order, each best at-large rank first; a group with no team is left out. */
export function bubbleGroups<T extends { bubble: string | null; at_large_rank: number | null }>(rows: T[]) {
    return BUBBLE_GROUPS
        .map((g) => ({ ...g, rows: rows.filter((r) => r.bubble === g.key).sort((a, b) => (a.at_large_rank ?? Infinity) - (b.at_large_rank ?? Infinity)) }))
        .filter((g) => g.rows.length > 0);
}

export interface FieldRow {
    team_id: number;
    bid: boolean;
    auto_bid: boolean;
    projected_seed: number | null;
    resume_score: number;
    bubble: string | null;
}

/** One line of a region: a team, or an opening game's pair, whose winner takes the slot. */
export interface FieldUnit<T> { seed: number; teams: T[] }

export interface ProjectedField<T> {
    /** the games before the round of 64: the lowest at-large teams in pairs, then the lowest auto-bids in pairs */
    opening: [T, T][];
    /** four regions, each its eight first-round games top to bottom (1-16, 8-9, 5-12, 4-13, 6-11, 3-14, 7-10, 2-15) */
    regions: [FieldUnit<T>, FieldUnit<T>][][];
}

const GAMES: [number, number][] = [[1, 16], [8, 9], [5, 12], [4, 13], [6, 11], [3, 14], [7, 10], [2, 15]];

/**
 * Field size -> how many of its lowest at-large teams and of its lowest auto-bids play an opening game (sdv-py
 * `_OPENING_TEAMS`). Men: 65 teams from 2001, 68 from 2011, 76 from 2027; women: 68 from 2022, 76 from 2027.
 */
const OPENING_TEAMS: Record<number, [number, number]> = { 64: [0, 0], 65: [0, 2], 68: [4, 4], 76: [12, 12] };
/** What the tournament calls its opening games: the First Four, or from 2027 the twelve games of the Opening Round. */
export const openingName = (games: number): string => (games === 4 ? 'First Four' : games === 1 ? 'Opening game' : 'Opening Round');
const inPairs = <T>(xs: T[]): [T, T][] => Array.from({ length: xs.length / 2 }, (_, i) => [xs[2 * i], xs[2 * i + 1]]);

/**
 * The producer's projected field (bid, projected_seed) as a bracket of 64 slots. The producer seeds on `resume_score`
 * (sdv-py `_seed_field`): the lowest at-large teams and the lowest auto-bids play the opening games in pairs
 * (1st-2nd, 3rd-4th, ... of each group by score), and a pair holds one slot on its seed line. Each line's four slots go to
 * the regions on the S-curve, serpentine (line 1 best to region 1, line 2 best to region 4, ...). The committee's
 * bracketing rules (conference separation, geography) are not applied. null when the field does not fill sixteen
 * lines of four (the producer's fallback for a field of any other size).
 */
export function projectedField<T extends FieldRow>(rows: T[]): ProjectedField<T> | null {
    // Seeding and the at-large/automatic split use these values before
    // the opening pairs are drawn. Never let a text flag change the field.
    if (rows.some(r => typeof r.bid !== 'boolean' || (r.bid && (!Number.isSafeInteger(r.team_id) || r.team_id <= 0
        || typeof r.auto_bid !== 'boolean' || !Number.isFinite(r.resume_score))))) return null;
    const field = rows.filter((r) => r.bid && r.projected_seed != null).sort((a, b) => b.resume_score - a.resume_score);
    // Dropping an unseeded bid can turn a damaged 76-team field into a plausible smaller bracket.
    if (rows.some((r) => r.bid && r.projected_seed == null) || new Set(field.map((r) => r.team_id)).size !== field.length) return null;
    const atLarge = field.filter((r) => !r.auto_bid);
    const auto = field.filter((r) => r.auto_bid);
    const [nAtLarge, nAuto] = OPENING_TEAMS[field.length] ?? [Infinity, Infinity];
    if (atLarge.length < nAtLarge || auto.length < nAuto) return null;
    const lowest = (group: T[], n: number) => inPairs(group.slice(group.length - n));
    const opening = [...lowest(atLarge, nAtLarge), ...lowest(auto, nAuto)];
    if (opening.some(([a, b]) => a.projected_seed !== b.projected_seed)) return null;
    const inOpening = new Set(opening.flat());
    // ponytail: a pair is placed on its line by its mean score, as sdv-py places it; ordering only, nothing shown
    const units = [
        ...field.filter((r) => !inOpening.has(r)).map((r) => ({ score: r.resume_score, unit: { seed: r.projected_seed!, teams: [r] } })),
        ...opening.map(([a, b]) => ({ score: (a.resume_score + b.resume_score) / 2, unit: { seed: a.projected_seed!, teams: [a, b] } })),
    ];
    const lines = new Map<number, FieldUnit<T>[]>();
    for (const { unit } of units.sort((a, b) => b.score - a.score)) lines.set(unit.seed, [...(lines.get(unit.seed) ?? []), unit]);
    for (let s = 1; s <= 16; s++) if (lines.get(s)?.length !== 4) return null;
    const at = (seed: number, region: number) => lines.get(seed)![seed % 2 === 1 ? region : 3 - region];
    const regions = [0, 1, 2, 3].map((r) => GAMES.map(([a, b]) => [at(a, r), at(b, r)] as [FieldUnit<T>, FieldUnit<T>]));
    return { opening, regions };
}

/**
 * A snapshot taken after its season's games ended: dated April 1 of the END year or later (the title game is in early
 * April, Selection Sunday mid-March). ponytail: a fixed calendar cut; read the producer's season-end day if it ships one.
 */
export const isFinalSnapshot = (s: Snapshot): boolean => s.as_of_date >= `${s.season}-04-01`;

/** A snapshot day as the page prints it: "November 3, 2026". */
export const snapshotDay = (isoDate: string): string =>
    new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** A W-L record as one cell. */
export const record = (w: number | null | undefined, l: number | null | undefined): string => (w == null || l == null ? '—' : `${w}-${l}`);
