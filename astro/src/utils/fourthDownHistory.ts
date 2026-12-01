/**
 * 'gop-plus': the fourth-down decision history (/plus/fourth-downs). One team-season's graded fourth downs from the
 * Data API's pbp table (resources/sdv.ts retrieveTeamFourthDowns), read the way the game page's Fourth Down Bot card
 * and Decision Summary read them (utils/fourthDown.ts): the same "what the offense did" rule, the same per-option win
 * probabilities, nothing re-modelled. College only: the NFL pbp table does not carry the bot's columns.
 */
import { fourthDownDecision, fourthDownGap, type FourthDownChoice } from './fourthDown';

/** The pbp columns the page reads; the rest of a row is never fetched. */
export const FOURTH_DOWN_COLUMNS = [
    'game_id', 'week', 'seasonType', 'game_play_number', 'period', 'clock.displayValue',
    'start.distance', 'start.yardsToEndzone', 'start.pos_score_diff', 'def_pos_team_id', 'start.def_pos_team.name',
    'text', 'fourth_down_recommendation', 'go_wp', 'fg_wp', 'punt_wp',
    // fourthDownDecision's flags
    'punt', 'fg_attempt', 'pass', 'rush', 'sack_vec', 'kneel_down', 'penalty_flag', 'punt_play', 'first_down_penalty', 'penalty_no_play',
] as const;

export type FourthDownRow = Record<(typeof FOURTH_DOWN_COLUMNS)[number], unknown>;

export interface FourthDownDecisionRow {
    gameId: string
    week: number | null
    seasonType: number | null
    playNumber: number | null
    period: number
    clock: string
    distance: number | null
    yardsToEndzone: number | null
    /** the offense's score minus the defense's before the snap */
    scoreDiff: number | null
    opponentId: string | null
    opponentName: string | null
    text: string
    rec: FourthDownChoice
    call: FourthDownChoice
    agreed: boolean
    /** win probability (0-100 points) left on the field: the bot's option minus the one taken; 0 when they agreed, null when a WP is missing */
    wpCost: number | null
    /** the bot's margin over its next-best option, in WP points (fourthDownGap) */
    gap: number | null
}

const CHOICES: readonly FourthDownChoice[] = ['go', 'field_goal', 'punt'];
const WP_KEY: Record<FourthDownChoice, 'go_wp' | 'fg_wp' | 'punt_wp'> = { go: 'go_wp', field_goal: 'fg_wp', punt: 'punt_wp' };
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const intOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export const CHOICE_LABEL: Record<FourthDownChoice, string> = { go: 'Go for it', field_goal: 'Field goal', punt: 'Punt' };

/** A pbp row to a decision; null when the bot had no pick or the snap does not stand (a no-play, a kneel). */
export function toDecision(row: FourthDownRow): FourthDownDecisionRow | null {
    const rec = row.fourth_down_recommendation as FourthDownChoice;
    if (!CHOICES.includes(rec)) return null;
    const call = fourthDownDecision(row);
    if (!call) return null;
    const best = row[WP_KEY[rec]], chosen = row[WP_KEY[call]];
    const agreed = rec === call;
    const wpCost = agreed ? 0 : finite(best) && finite(chosen) ? Math.max(0, best - chosen) * 100 : null;
    return {
        gameId: String(row.game_id),
        week: intOrNull(row.week),
        seasonType: intOrNull(row.seasonType),
        playNumber: intOrNull(row.game_play_number),
        period: intOrNull(row.period) ?? 0,
        clock: String(row['clock.displayValue'] ?? ''),
        distance: intOrNull(row['start.distance']),
        yardsToEndzone: intOrNull(row['start.yardsToEndzone']),
        scoreDiff: intOrNull(row['start.pos_score_diff']),
        opponentId: row.def_pos_team_id == null ? null : String(row.def_pos_team_id),
        opponentName: typeof row['start.def_pos_team.name'] === 'string' ? row['start.def_pos_team.name'] as string : null,
        text: String(row.text ?? ''),
        rec, call, agreed, wpCost,
        gap: fourthDownGap(row),
    };
}

/** Postseason after the regular season, then week, then the play's order in its game. */
export function sortChronological(a: FourthDownDecisionRow, b: FourthDownDecisionRow): number {
    return (a.seasonType ?? 0) - (b.seasonType ?? 0) || (a.week ?? 0) - (b.week ?? 0)
        || a.gameId.localeCompare(b.gameId) || (a.playNumber ?? 0) - (b.playNumber ?? 0);
}

// ---- the search form ----

export const ZONES = { own: 'Own half', opp: 'Opponent 21-50', rz: 'Red zone' } as const;
export const DISTANCES = { '1': '1 yard', '2-3': '2-3 yards', '4-6': '4-6 yards', '7+': '7+ yards' } as const;
export const SCORES = { trailing: 'Trailing', tied: 'Tied', leading: 'Leading' } as const;
export const VERDICTS = { agree: 'Agreed with the bot', disagree: 'Went against the bot' } as const;
export const QUARTERS = { '1': 'Q1', '2': 'Q2', '3': 'Q3', '4': 'Q4', ot: 'OT' } as const;
export const SORTS = { time: 'Chronological', cost: 'WP left, most first' } as const;

export interface FourthDownFilters {
    call?: FourthDownChoice
    rec?: FourthDownChoice
    verdict?: keyof typeof VERDICTS
    zone?: keyof typeof ZONES
    dist?: keyof typeof DISTANCES
    score?: keyof typeof SCORES
    quarter?: keyof typeof QUARTERS
    q?: string
    sort: keyof typeof SORTS
}

const pick = <T extends string>(v: string | null, allowed: readonly T[]): T | undefined =>
    v !== null && (allowed as readonly string[]).includes(v) ? v as T : undefined;

/** The query string to filters; anything not on a list is dropped, never echoed. */
export function parseFilters(params: URLSearchParams): FourthDownFilters {
    const q = (params.get('q') ?? '').trim().slice(0, 60);
    return {
        call: pick(params.get('call'), CHOICES),
        rec: pick(params.get('rec'), CHOICES),
        verdict: pick(params.get('verdict'), Object.keys(VERDICTS) as (keyof typeof VERDICTS)[]),
        zone: pick(params.get('zone'), Object.keys(ZONES) as (keyof typeof ZONES)[]),
        dist: pick(params.get('dist'), Object.keys(DISTANCES) as (keyof typeof DISTANCES)[]),
        score: pick(params.get('score'), Object.keys(SCORES) as (keyof typeof SCORES)[]),
        quarter: pick(params.get('quarter'), Object.keys(QUARTERS) as (keyof typeof QUARTERS)[]),
        q: q || undefined,
        sort: pick(params.get('sort'), Object.keys(SORTS) as (keyof typeof SORTS)[]) ?? 'time',
    };
}

function inZone(ytez: number | null, zone: keyof typeof ZONES): boolean {
    if (ytez === null) return false;
    if (zone === 'own') return ytez > 50;
    if (zone === 'opp') return ytez > 20 && ytez <= 50;
    return ytez <= 20;
}

function inDistance(d: number | null, dist: keyof typeof DISTANCES): boolean {
    if (d === null) return false;
    if (dist === '1') return d <= 1;
    if (dist === '2-3') return d >= 2 && d <= 3;
    if (dist === '4-6') return d >= 4 && d <= 6;
    return d >= 7;
}

export function applyFilters(rows: readonly FourthDownDecisionRow[], f: FourthDownFilters): FourthDownDecisionRow[] {
    const needle = f.q?.toLowerCase();
    const out = rows.filter((r) =>
        (!f.call || r.call === f.call)
        && (!f.rec || r.rec === f.rec)
        && (!f.verdict || (f.verdict === 'agree') === r.agreed)
        && (!f.zone || inZone(r.yardsToEndzone, f.zone))
        && (!f.dist || inDistance(r.distance, f.dist))
        && (!f.score || (r.scoreDiff !== null && (f.score === 'trailing' ? r.scoreDiff < 0 : f.score === 'tied' ? r.scoreDiff === 0 : r.scoreDiff > 0)))
        && (!f.quarter || (f.quarter === 'ot' ? r.period >= 5 : r.period === Number(f.quarter)))
        && (!needle || r.text.toLowerCase().includes(needle) || (r.opponentName ?? '').toLowerCase().includes(needle)));
    return f.sort === 'cost'
        ? out.sort((a, b) => (b.wpCost ?? -1) - (a.wpCost ?? -1) || sortChronological(a, b))
        : out.sort(sortChronological);
}

/** `unknown`: disagreements whose WP cost can't be read (an option's WP missing); `wpLeft` is a floor when it is above 0. */
export interface FourthDownTotals { decisions: number; agreed: number; wpLeft: number; unknown: number }

/** The Decision Summary's three numbers over a list: decisions, agreements, and WP points left on the disagreements. */
export function totals(rows: readonly FourthDownDecisionRow[]): FourthDownTotals {
    return rows.reduce((t, r) => ({
        decisions: t.decisions + 1,
        agreed: t.agreed + (r.agreed ? 1 : 0),
        wpLeft: t.wpLeft + (r.wpCost ?? 0),
        unknown: t.unknown + (r.wpCost === null ? 1 : 0),
    }), { decisions: 0, agreed: 0, wpLeft: 0, unknown: 0 });
}
