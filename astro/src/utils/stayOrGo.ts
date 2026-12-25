/**
 * Stay in college or enter the NFL draft (/stay-or-go, 'cfb-stay-or-go', ACC-2026-0572): what a draft pick's rookie contract pays, how long
 * players picked there have lasted, and the college pay that would make up for waiting a year. Pure arithmetic, shared by the page and its
 * island. Money is in millions of dollars.
 *
 * A rookie deal runs four years and the league's labor agreement fixes its shape, so its yearly cash follows from the total:
 * - Rounds 1 to 3: a signing bonus S, the rookie minimum m in the first season, then a salary that grows each year by a quarter of what
 *   the first season counts against the cap (S / 4 + m). The four seasons add up to 1.375 S + 5.5 m.
 * - Rounds 4 to 7: a signing bonus, which is all that is guaranteed, and each season's minimum.
 * Checked on the 2022 to 2026 drafts: the bonus worked out this way is the recorded one for 1,160 of 1,174 picks; the rest were cut,
 * traded or recorded without a guarantee. No college dollar figure is on the page: the reader types his own.
 */
import { numberOrNull } from './numberDisplay';

export const LAST_PICK = 262;
/** A draft has 250 picks or more; a class with fewer signed deals than this is not in yet. */
const MIN_SCALE = 200;
/** The minimum salary of the 2026 draft class in its first, second, third and fourth seasons; each class after it gets $45,000 more. */
const MINIMUMS_2026 = [0.885, 1.05, 1.165, 1.28];
const MINIMUM_STEP = 0.045;
export const minimums = (draft: number): number[] => MINIMUMS_2026.map((m) => m + MINIMUM_STEP * (draft - 2026));

export interface RookieDealRow { draft_round: number | string | null; draft_overall: number | string | null; value: number | string | null; guaranteed: number | string | null }
export interface DraftedRow { draft_year: number | string | null; draft_pick: number | string | null; last_season: number | string | null }
export interface LaterDealRow { draft_year: number | string | null; draft_overall: number | string | null; year_signed: number | string | null; apy_cap_pct: number | string | null }

/** One pick's four-year deal: total, guaranteed, cash in the first season, cash in the fourth. */
export interface PickPay { pick: number; total: number; guaranteed: number; first: number; fourth: number }
export interface Outcome { from: number; to: number; players: number; /** shares, 0 to 1 */ fourthYear: number; fifthYear: number; goodDeal: number; bigDeal: number }
export interface StayBoard { draft: number; drafts: [number, number]; pay: PickPay[]; outcomes: Outcome[] }

/** Where the odds change: the top ten, the rest of round 1, round 2, then about a round at a time. */
const BANDS: readonly (readonly [number, number])[] = [[1, 10], [11, 32], [33, 64], [65, 102], [103, 140], [141, 180], [181, LAST_PICK]];
/** A later contract's yearly average as a share of that year's salary cap: about $10 million and $20 million under the 2026 cap ($301.2 million). */
export const GOOD_DEAL = 0.033;
export const BIG_DEAL = 0.066;
/** Drafts whose fifth season is over, ten of them. */
export const outcomeDrafts = (season: number): [number, number] => [season - 14, season - 5];

export function pickPay(row: RookieDealRow, draft: number): PickPay | null {
    const pick = numberOrNull(row.draft_overall), round = numberOrNull(row.draft_round), total = numberOrNull(row.value);
    if (pick === null || round === null || total === null) return null;
    const mins = minimums(draft), salaries = mins.reduce((a, b) => a + b, 0);
    const recorded = numberOrNull(row.guaranteed) ?? 0;
    const bonus = Math.max(0, round <= 3 ? (total - 5.5 * mins[0]) / 1.375 : recorded || total - salaries);
    return {
        pick, total, guaranteed: Math.max(bonus, recorded), first: bonus + mins[0],
        fourth: round <= 3 ? mins[0] + 0.75 * (bonus / 4 + mins[0]) : mins[3],
    };
}

/** The class's deals by pick, the largest when a pick has two; null before the class has signed. */
export function payScale(rows: readonly RookieDealRow[], draft: number): PickPay[] | null {
    const byPick = new Map<number, PickPay>();
    for (const row of rows) {
        const pay = pickPay(row, draft);
        if (pay && pay.total > (byPick.get(pay.pick)?.total ?? 0)) byPick.set(pay.pick, pay);
    }
    return byPick.size < MIN_SCALE ? null : [...byPick.values()].sort((a, b) => a.pick - b.pick);
}

export function outcomes(drafted: readonly DraftedRow[], deals: readonly LaterDealRow[]): Outcome[] {
    const best = new Map<string, number>();
    for (const d of deals) {
        const year = numberOrNull(d.draft_year), signed = numberOrNull(d.year_signed), share = numberOrNull(d.apy_cap_pct);
        if (year === null || signed === null || share === null || signed <= year) continue; // the rookie deal itself
        const key = `${year}-${d.draft_overall}`;
        best.set(key, Math.max(best.get(key) ?? 0, share));
    }
    return BANDS.flatMap(([from, to]) => {
        const group = drafted.filter((p) => { const n = numberOrNull(p.draft_pick); return n !== null && n >= from && n <= to; });
        if (!group.length) return [];
        const share = (test: (p: DraftedRow) => boolean) => group.filter(test).length / group.length;
        const lasted = (seasons: number) => share((p) => (numberOrNull(p.last_season) ?? 0) - Number(p.draft_year) + 1 >= seasons);
        const signed = (floor: number) => share((p) => (best.get(`${p.draft_year}-${p.draft_pick}`) ?? 0) >= floor);
        return [{ from, to, players: group.length, fourthYear: lasted(4), fifthYear: lasted(5), goodDeal: signed(GOOD_DEAL), bigDeal: signed(BIG_DEAL) }];
    });
}

/** The pick's deal, or its nearest neighbor's: a forfeited pick has none, and a class can be short of a signing. */
export const payAt = (scale: readonly PickPay[], pick: number): PickPay =>
    scale.reduce((a, b) => (Math.abs(b.pick - pick) < Math.abs(a.pick - pick) ? b : a));
export const outcomeAt = (rows: readonly Outcome[], pick: number): Outcome | null => rows.find((o) => pick >= o.from && pick <= o.to) ?? null;

export interface StayChoice { now: number; later: number }
export interface Comparison {
    go: PickPay; stay: PickPay;
    /** the same four seasons: a rookie deal, against three seasons of the later one */ goPay: number; stayPay: number;
    /** the college pay that makes the two equal; zero or less when the later pick pays more by itself */ even: number;
}
export function compare(scale: readonly PickPay[], choice: StayChoice): Comparison {
    const go = payAt(scale, choice.now), stay = payAt(scale, choice.later);
    const stayPay = stay.total - stay.fourth;
    return { go, stay, goPay: go.total, stayPay, even: go.total - stayPay };
}

export const START: StayChoice = { now: 75, later: 60 };
/** "75-60" in ?picks=. The college offer is never put in the address. */
export const encodeChoice = (c: StayChoice): string => `${c.now}-${c.later}`;
export function decodeChoice(text: string | null): StayChoice {
    const m = /^(\d{1,3})-(\d{1,3})$/.exec(text ?? '');
    const picks = m ? [Number(m[1]), Number(m[2])] : [];
    return picks.length && picks.every((p) => p >= 1 && p <= LAST_PICK) ? { now: picks[0], later: picks[1] } : { ...START };
}

/** A typed offer in millions: "$1,500,000", "1.5M", "750k"; null when it is empty or not an amount. */
export function parseOffer(text: string): number | null {
    const m = /^\$?\s*(\d[\d,]*(?:\.\d+)?|\.\d+)\s*(k|m|thousand|million)?$/i.exec(text.trim());
    if (!m) return null;
    const n = Number(m[1].replace(/,/g, '')), unit = (m[2] ?? '').toLowerCase()[0];
    const millions = unit === 'm' ? n : unit === 'k' || unit === 't' ? n / 1e3 : n / 1e6;
    return Number.isFinite(millions) && millions < 1000 ? millions : null;
}

/** "$39.0 million", "$2.21 million", "$885,000"; the sign is dropped. */
export function money(millions: number): string {
    const m = Math.abs(millions);
    if (m >= 9.995) return `$${(Math.round(m * 10) / 10).toFixed(1)} million`;
    const thousands = Math.round(m * 200) * 5;
    return thousands >= 1000 ? `$${(Math.round(m * 100) / 100).toFixed(2)} million` : `$${(thousands * 1000).toLocaleString('en-US')}`;
}
export const percent = (share: number): string => `${Math.round(share * 100)}%`;
