/**
 * BB-G62, behind 'bball-two-for-one': the 2-for-1 card's numbers and the play marker, from the possession log's BB-D44
 * columns (resources/twoForOne.ts). The line is sportsdataverse-py's `two_for_one_summary` over the same possessions: the go
 * rate, how often each choice got the ball back, and the net points gap inside 1-second change-clock bins
 * (test/twoForOne.test.ts holds it to that function's output). Pure.
 *
 * The gap describes what happened; it is never "the value of going 2-for-1" (ClaudeCowork
 * specs/2026-11-26-nba-two-for-one-flag-design.md section 5).
 */
import type { NbaGame, NbaPlay } from '../resources/nbaGame';
import { playKinds } from '../basketball/playControls';

/** What isChoice reads, on both reads' rows. */
interface ChoiceRow {
    period: number;
    /** the team's lead when it got the ball; null when the log cannot tell */
    margin_at_change: number | null;
    is_garbage_time: boolean | null;
}

/** A went or held possession of the season. */
export interface SeasonChoiceRow extends ChoiceRow {
    game_id: string;
    offense_team_id: number;
    two_for_one: string;
    /** seconds left in the period when the team got the ball */
    change_clock: number;
    /** the team had the ball again in the period, after the opponent */
    extra_possession: boolean;
    /** the team's points minus the opponent's from this possession to the end of the period */
    sequence_net: number;
}

/** A flagged possession of one game. */
export interface GameFlaggedRow extends ChoiceRow { offense_team_id: number; two_for_one: string; first_shot_clock: number | null }

/** In the 4th quarter and overtime only possessions within this margin count: late fouling is not a 2-for-1 choice (the producer's late_margin_max). */
export const LATE_MARGIN_MAX = 10;
/** A rate on fewer possessions than this is muted, and the net points range is left out. */
export const MIN_SAMPLE = 20;

/**
 * Whether a possession counts as a 2-for-1 choice, for the card and the play mark alike: outside garbage time, and in the 4th
 * quarter and overtime within LATE_MARGIN_MAX. The rules of the producer's two_for_one_summary; a null of either is out there too.
 */
export const isChoice = (r: ChoiceRow) => r.is_garbage_time === false
    && (Number(r.period) < 4 || (r.margin_at_change !== null && Math.abs(r.margin_at_change) <= LATE_MARGIN_MAX));

export interface TwoForOneLine {
    went: number;
    held: number;
    goRate: number | null;
    /** the share of went / held possessions with another possession before the end of the period */
    extraWent: number | null;
    extraHeld: number | null;
    /** mean net points when the team went minus when it held, inside 1-second clock bins; null with no bin holding both */
    net: number | null;
    /** half the 90% range of `net`, leaving out one game at a time; null under MIN_SAMPLE went or held, where a few games can agree by chance */
    netMargin: number | null;
}

export interface TwoForOneCard { team: TwoForOneLine; league: TwoForOneLine; teams: number }

const Z90 = 1.645;
const ratio = (n: number, d: number) => (d > 0 ? n / d : null);

/** Per clock bin: went net points and count, held net points and count. */
type Cells = Map<number, [number, number, number, number]>;

function addTo(cells: Cells, r: SeasonChoiceRow): void {
    const bin = Math.ceil(r.change_clock);
    const c = cells.get(bin) ?? [0, 0, 0, 0];
    const i = r.two_for_one === 'went' ? 0 : 2;
    c[i] += r.sequence_net;
    c[i + 1] += 1;
    cells.set(bin, c);
}

/** Went minus held within each bin, weighted by the bin's possessions; `less` is a game's cells to leave out. */
function binnedGap(cells: Cells, less?: Cells): number | null {
    let sum = 0, weight = 0;
    for (const [bin, c] of cells) {
        const out = less?.get(bin) ?? [0, 0, 0, 0];
        const [wentNet, went, heldNet, held] = c.map((v, i) => v - out[i]);
        if (went === 0 || held === 0) continue;
        sum += (wentNet / went - heldNet / held) * (went + held);
        weight += went + held;
    }
    return ratio(sum, weight);
}

/** The line over went and held possessions already past isChoice (twoForOneCard). */
function lineOf(rows: SeasonChoiceRow[]): TwoForOneLine {
    const went = rows.filter((r) => r.two_for_one === 'went');
    const held = rows.filter((r) => r.two_for_one === 'held');
    const extra = (rs: SeasonChoiceRow[]) => ratio(rs.filter((r) => r.extra_possession).length, rs.length);
    const all: Cells = new Map();
    const games = new Map<string, Cells>();
    for (const r of rows) {
        const game = games.get(r.game_id) ?? new Map();
        games.set(r.game_id, game);
        addTo(all, r);
        addTo(game, r);
    }
    // the delete-one-game jackknife: whole games, since a game's possessions are not independent. Against the producer's
    // whole-game bootstrap it runs about 15% wider (NBA 2025-26 and 2026-27, WNBA 2026)
    const without = [...games.values()].map((g) => binnedGap(all, g)).filter((v): v is number => v !== null);
    const n = without.length;
    const mean = without.reduce((t, v) => t + v, 0) / n;
    const netMargin = Math.min(went.length, held.length) < MIN_SAMPLE || n < 2 ? null : Z90 * Math.sqrt(((n - 1) / n) * without.reduce((t, v) => t + (v - mean) ** 2, 0));
    return {
        went: went.length, held: held.length, goRate: ratio(went.length, went.length + held.length),
        extraWent: extra(went), extraHeld: extra(held), net: binnedGap(all), netMargin,
    };
}

/** The team's line and the league's over the same rows; null when the team has no went or held possession. */
export function twoForOneCard(rows: SeasonChoiceRow[], teamId: number): TwoForOneCard | null {
    const kept = rows.filter(isChoice);
    const team = kept.filter((r) => Number(r.offense_team_id) === teamId);
    if (team.length === 0) return null;
    return { team: lineOf(team), league: lineOf(kept), teams: new Set(kept.map((r) => Number(r.offense_team_id))).size };
}

/** ESPN's clock ("1:05", "28.5") in seconds; null when it is not one. */
function clockSeconds(clock: string): number | null {
    const m = clock.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
    return m ? Number(m[1] ?? 0) * 60 + Number(m[2]) : null;
}

/**
 * ESPN's clock for a shot is the stats feed's to the tenth in most seasons and up to 0.9 seconds lower in others (the NBA's
 * 2015-16 and 2024-25, the WNBA's 2025). Of the 469 went possessions in 240 sampled finals, 467 have their shot this close; ESPN has
 * no such shot for the other two.
 */
const CLOCK_TOLERANCE = 1;

/**
 * The plays to mark: the first shot of each went possession the card would count (isChoice), found in ESPN's play-by-play by the period, the side and the clock.
 * A possession with no such shot there marks nothing.
 */
export function wentTwoForOnePlays(game: Pick<NbaGame, 'plays' | 'home' | 'away'>, reads: { teams: { home: number; away: number } | null; rows: GameFlaggedRow[] }): Set<string> {
    const marked = new Set<string>();
    if (!reads.teams) return marked;
    for (const r of reads.rows) {
        if (r.two_for_one !== 'went' || r.first_shot_clock === null || !isChoice(r)) continue;
        const side = Number(r.offense_team_id) === reads.teams.home ? game.home : Number(r.offense_team_id) === reads.teams.away ? game.away : null;
        if (!side) continue;
        let best: NbaPlay | null = null, gap = CLOCK_TOLERANCE;
        for (const p of game.plays) {
            if (p.period !== Number(r.period) || p.teamId !== Number(side.team.id) || !playKinds(p).includes('fg')) continue;
            const at = clockSeconds(p.clock);
            if (at === null) continue;
            const d = Math.abs(at - r.first_shot_clock);
            // strictly nearer, so of two shots at the same clock the first is marked
            if (d < gap) { best = p; gap = d; }
        }
        if (best) marked.add(best.id);
    }
    return marked;
}
