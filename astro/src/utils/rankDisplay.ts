import type { League } from './league';
import { numberOrNull, roundNumber } from './numberDisplay';

/** A rank column's ties: each shared rank -> the best place its entries hold, the number "T-" prints. */
export type Ties = ReadonlyMap<number, number>;

/**
 * The ties of one rank column, read from the ranks it holds more than once: a single rank cannot say it is shared.
 * Missing and non-numeric entries are skipped. Two producer conventions:
 * - `min` (the college team summaries since cfbfastR-cfb-data #219): two teams tied for sixth are both 6, the next is 8;
 * - averaged (the basketball tables, the site's averageRanks boards, the college releases until their reprocess), told by
 *   any x.5 in the column: places 8-10 are all 9 and places 8-11 all 9.5, and both read "T-8".
 *
 * A tie counts only where the column proves its place, so a marker is never wrong: exactly `place - 1` entries rank better
 * and, for `min`, the next rank leaves room for every entry of the tie. A filtered or capped read that is missing someone
 * ranked better and an averaged column with no x.5 stay unmarked. Rows must be one per ranked entry: copies of a row are
 * caught where the next rank follows at once (1, 2, 2, 3), not at the column's end.
 *
 * undefined for the NFL, whose pages print a rank as they always have (owner 2026-12-15: "CFB and basketball").
 */
export function tiedRanks(ranks: Iterable<unknown>, league: League | undefined): Ties | undefined {
    if (league === 'nfl') return undefined;
    const tied = new Map<number, number>();
    const sorted = [...ranks].map(numberOrNull).filter((n) => n !== null).toSorted((a, b) => a - b);
    const averaged = sorted.some((n) => !Number.isInteger(n));
    for (let start = 0, end = 0; start < sorted.length; start = end) {
        while (end < sorted.length && sorted[end] === sorted[start]) end++;
        const size = end - start;
        const place = start + 1;
        const proven = averaged
            ? sorted[start] === place + (size - 1) / 2
            : sorted[start] === place && (end === sorted.length || sorted[end] > end);
        if (size > 1 && proven) tied.set(sorted[start], place);
    }
    return tied;
}

/** Per rank column, the column's tiedRanks over `rows`: what a view hands formatRank as `ties`. */
export type RankTies = Record<string, Ties | undefined>;
export function rankTies(rows: readonly object[], columns: readonly string[], league: League | undefined): RankTies {
    return Object.fromEntries(columns.map((c) => [c, tiedRanks(rows.map((r) => (r as Record<string, unknown> | null)?.[c]), league)]));
}

/**
 * `ties` for the ranks of `row`, when `row` and the pool `ties` was read from are two separately cached reads: only the
 * metrics whose value and rank agree with `poolRow`, the same entry in the pool. A different season, or no pool row: none.
 */
export function tiesOfRow(row: object | null | undefined, poolRow: object | null | undefined, metrics: readonly string[], ties: RankTies): RankTies {
    const a = row as Record<string, unknown> | null | undefined;
    const b = poolRow as Record<string, unknown> | null | undefined;
    if (!a || !b) return {};
    const same = (k: string) => numberOrNull(a[k]) !== null && numberOrNull(a[k]) === numberOrNull(b[k]);
    if (!same('season')) return {};
    return Object.fromEntries(metrics.filter((m) => same(m) && same(`${m}_rank`)).map((m) => [`${m}_rank`, ties[`${m}_rank`]]));
}

/**
 * A rank as a page prints it: "6", or "T-6" for a tie. A view that has the rank's whole column passes its `ties`
 * (tiedRanks): a rank in it reads "T-<best place>" and one the column does not prove is plain, an x.5 too (four entries
 * at places 8-11 are all 9.5, so its floor can be the wrong place). Without `ties` (a view with only one row, and the
 * NFL) an averaged x.5 marks itself, as before: 6.5 reads "T-6".
 */
export function formatRank(rank: number | undefined | null, ties?: Ties | null) {
    if (!rank && rank != 0) {
        return "N/A"
    }

    const place = ties?.get(Number(rank));
    if (place !== undefined) return `T-${place}`;

    let tied = !ties && (String(rank)?.includes(".5") || false)
    let rankString = ""
    if (rank && tied) {
        rankString = `T-${roundNumber(Math.floor(rank), 2, 0)}`;
    } else if (rank) {
        rankString = `${roundNumber(Math.floor(rank), 2, 0)}`
    } else {
        rankString = "N/A"
    }
    return rankString
}

/** "1st", "22nd", "94th" -- for a percentile, which `formatRank` deliberately does not suffix. */
export function ordinal(n: number): string {
    const rem100 = Math.abs(n) % 100;
    const rem10 = rem100 % 10;
    const suffix = rem100 >= 11 && rem100 <= 13 ? "th"
        : rem10 === 1 ? "st" : rem10 === 2 ? "nd" : rem10 === 3 ? "rd" : "th";
    return `${n}${suffix}`;
}
