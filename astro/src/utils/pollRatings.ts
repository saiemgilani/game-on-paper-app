/**
 * 'cfb-poll-ratings' (ACC-2026-0580): what the GoP vs Polls view of /rankings adds beside a week's poll. Each team's move since the
 * poll before, ESPN's FPI rank and the betting market's from the same week, its preseason place, and the teams GoP and FPI both put on
 * the same side of the poll. Every rank but the market's (utils/marketRating.ts) is the producer's (`cfb.poll_analytics`,
 * `cfb.ratings_weekly`, `cfb.fpi_weekly`); this lines them up.
 */
import { POLL_DEPTH, type CompareRow, type CompareWeek, type Comparison, type Poll, type PollRow } from './rankings';

export const POLL_RATINGS_FLAG = 'cfb-poll-ratings';

/** One team in one of ESPN's weekly FPI snapshots. What a snapshot has seen is `fpiThrough`, never its week number alone. */
export interface FpiRank { team_id: string; season_type: number; week: number; rank: number | null; last_updated: string | null; snapshot_out_of_sequence: boolean | null }

const DAY = 86_400_000;
/** The first season whose `last_updated` is the day the ratings were computed; before it the stamp repeats across weeks. */
const DATED_FROM = 2023;
/** the one snapshot of a season whose week number is not its week (see fpiThrough) */
const STRAY_WEEK: Record<number, number> = { 2005: 16, 2020: 16 };
/**
 * The last week whose games a snapshot has seen, or null when that is not a whole week. ESPN's week number does not say: through 2025
 * week w's snapshot has week w's games in it, and in 2026 it has only week w-1's. So a dated snapshot goes by its day: week 1 ends on
 * Labor Day and each later week with its Saturday. One from a Thursday to a Saturday has part of a slate in it, and one ESPN
 * overwrote after the season has all of them; 2020's last was taken partway through Week 16, and 2005's
 * last is a preseason one. Each snapshot's own win and loss totals
 * agree with this in every season from 2005.
 */
export function fpiThrough(season: number, r: Pick<FpiRank, 'week' | 'last_updated' | 'snapshot_out_of_sequence'>): number | null {
    if (r.snapshot_out_of_sequence !== false) return null;
    if (season < DATED_FROM) return STRAY_WEEK[season] === r.week ? null : r.week;
    const day = Date.parse((r.last_updated ?? '').slice(0, 10));
    if (Number.isNaN(day) || new Date(day).getUTCDay() >= 4) return null;
    const september = Date.UTC(season, 8, 1), labor = september + ((8 - new Date(september).getUTCDay()) % 7) * DAY;
    return Math.floor((day - labor + DAY) / (7 * DAY)) + 1;
}

export interface PollRatingRow {
    fpi: number | null;
    /** place by the season's closing point spreads (utils/marketRating.ts) */
    market: number | null;
    /** place in the season's first poll; null: not in it */
    preseason: number | null;
    /** places up since the poll before; null: new, dropped out or no poll before */
    move: number | null;
    /** 'in': new to the poll this week. 'out': dropped out of it this week */
    turn: 'in' | 'out' | null;
}
/** A team both ratings have above the poll, or both below it. */
export interface Disagreement { team_id: string; rank: number | null; gop: number; fpi: number; /** places, against the average of the two ratings */ gap: number }
export interface PollRatings {
    rows: Record<string, PollRatingRow>;
    /** false: no FPI snapshot goes with this week, or its read failed */
    fpi: boolean;
    /** false: no lines go with this week, or their read failed */
    market: boolean;
    /** the poll whose preseason places are shown: the AP's for the committee, which has none; null when the season has no preseason poll */
    preseason: Poll | null;
    higher: Disagreement[];
    lower: Disagreement[];
}
export const DISAGREEMENT_ROWS = 5;

export function pollRatings(polls: readonly PollRow[], fpi: readonly FpiRank[], season: number, at: CompareWeek, comparison: Comparison, market: ReadonlyMap<string, number> = new Map()): PollRatings {
    const own = new Map(polls.filter((r) => r.poll === at.poll && r.season_type === at.season_type && r.week === at.week).map((r) => [r.team_id, r]));
    const first = (p: Poll) => polls.filter((r) => r.poll === p && r.season_type === 2 && r.week === 1 && r.rank !== null);
    const preseason: Poll | null = [at.poll, 'ap' as const].find((p) => p !== 'cfp' && first(p).length > 0) ?? null;
    const opened = new Map((preseason ? first(preseason) : []).map((r) => [r.team_id, r.rank]));
    const espn = new Map(fpi.filter((r) => r.season_type === 2 && r.rank !== null && fpiThrough(season, r) === at.through).map((r) => [r.team_id, r.rank!]));
    const rows = Object.fromEntries([...comparison.ranked, ...comparison.unranked].map(({ team_id }): [string, PollRatingRow] => {
        const r = own.get(team_id), was = r?.prev_rank ?? null, is = r?.rank ?? null;
        return [team_id, {
            fpi: espn.get(team_id) ?? null, market: market.get(team_id) ?? null, preseason: opened.get(team_id) ?? null,
            move: was !== null && is !== null ? was - is : null, turn: r?.entered ? 'in' : r?.exited ? 'out' : null,
        }];
    }));
    const sides = [...comparison.ranked, ...comparison.unranked].flatMap((r) => disagreement(r, espn.get(r.team_id) ?? null));
    const by = (sign: 1 | -1) => sides.filter((d) => d.gap * sign > 0).sort((a, b) => (b.gap - a.gap) * sign || (a.rank ?? POLL_DEPTH + 1) - (b.rank ?? POLL_DEPTH + 1) || a.gop - b.gop).slice(0, DISAGREEMENT_ROWS);
    return { rows, fpi: espn.size > 0, market: market.size > 0, preseason, higher: by(1), lower: by(-1) };
}

/** An unranked team counts as the first place outside the poll, as the producer's volatility counts it. */
function disagreement({ team_id, rank, gop }: CompareRow, fpi: number | null): Disagreement[] {
    if (gop === null || fpi === null) return [];
    const place = rank ?? POLL_DEPTH + 1;
    return Math.sign(place - gop) * Math.sign(place - fpi) > 0 ? [{ team_id, rank, gop, fpi, gap: place - (gop + fpi) / 2 }] : [];
}
