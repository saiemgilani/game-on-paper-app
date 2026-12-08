/**
 * The fourth-down decisions the game page grades, play by play (`DecisionCard` in the expanded play row) and summed per
 * team ('decision-summary'). Both read the processor's per-play model columns: nothing here re-runs the model.
 */

export type FourthDownChoice = 'go' | 'field_goal' | 'punt';

/**
 * "field goal" (NFL, and a pre-snap foul's "(Field Goal formation)"), CFB's "45 yd FG GOOD", and the kicker fouls a CFB
 * row may name with no kick in its text ("Roughing the Kicker ... 1ST down"). Same pattern as sdv-py's `_FG_TEXT`.
 * shortcut: a fake field goal a defensive foul wiped out reads as a kick (no decision), as "(Punt formation)" does a
 * fake punt; reading the next snap's down would catch it.
 */
const FG_TEXT = /field goal|\bFG\b|roughing the (kicker|holder)|running into (the )?kicker/i;

/**
 * A punt or field goal, standing or wiped out. A wiped-out kick carries `punt: false` and, since sdv-py #1556,
 * `fg_attempt: false`, so `punt_play` and the text mark it, as tendencies' `_KICK` does.
 */
const isKick = (play: any): boolean =>
    !!(play.punt || play.punt_play || play.fg_attempt) || FG_TEXT.test(String(play.text ?? ''));

/** What the offense actually did, read off the play flags; null when ambiguous (a penalty-only row, say). */
export function fourthDownActual(play: any): FourthDownChoice | null {
    if (play.punt) return 'punt';
    if (play.fg_attempt) return 'field_goal';
    if (play.pass || play.rush || play.sack_vec) return 'go';
    return null;
}

/**
 * What the per-team summary counts: only the snap that stands, read off the processor's flags. A kneel is no decision.
 * A punt or field goal that stood is a kick whatever was flagged on the return. A snap that was not a kick (a pre-snap
 * foul included) the defense's foul turned into a first down (`first_down_penalty`) is a go. Any other no-play (a false start, delay of game, or a snap wiped
 * out and replayed) is skipped, kicks included: on a kick `first_down_penalty` is not trustworthy (2025 NFL: 4 of 26
 * such kicks were followed by another fourth down, so counting them would count one decision twice).
 * ponytail: a kick the defense's foul really did make a first down (Roughing the Kicker) is missed, ~0.5% of
 * decisions; reading the next snap's down would catch it. The per-play card keeps fourthDownActual.
 */
export function fourthDownDecision(play: any): FourthDownChoice | null {
    if (play.kneel_down === true) return null;
    if (play.penalty_flag === true) {
        if (play.first_down_penalty === true && !isKick(play)) return 'go';
        if (play.penalty_no_play === true) return null;
    }
    return fourthDownActual(play);
}

/** A play the card grades: a fourth down with a model recommendation. */
export const isGradedFourthDown = (play: any) => play?.start?.down == 4 && !!play.fourth_down_recommendation;

const WP_KEY: Record<FourthDownChoice, string> = { go: 'go_wp', field_goal: 'fg_wp', punt: 'punt_wp' };
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * G19 ('decision-near-ties'): a fourth down counts toward the summary only when the bot's pick was at least this many
 * points of win probability (0-100) ahead of the next-best option; a closer call is a near-tie, counted apart. The
 * card's LOW confidence label cuts at the same 1 point but on a different number, `go_boost` (Go against the best kick),
 * which is never smaller than this gap: a kick the card calls MEDIUM can still be a near-tie here.
 */
export const NEAR_TIE_WP_POINTS = 1.0;
// (a - b) * 100 for WPs a decimal point apart can land a hair under it (0.4513 - 0.4413 -> 0.99999...)
const GAP_EPSILON = 1e-9;

/**
 * The bot's margin on a play, in WP points: the recommended option's WP minus the best other option's. The card's
 * `go_boost` is Go minus the best kick, which is the same number unless the bot picks a kick and the other kick is
 * closer than going. Null when the play does not carry the pick's WP and at least one other option's.
 */
export function fourthDownGap(play: any): number | null {
    const rec = play?.fourth_down_recommendation as FourthDownChoice;
    const pick = WP_KEY[rec] ? play[WP_KEY[rec]] : undefined;
    if (!finite(pick)) return null;
    const others = (Object.keys(WP_KEY) as FourthDownChoice[]).filter((k) => k !== rec).map((k) => play[WP_KEY[k]]).filter(finite);
    return others.length ? (pick - Math.max(...others)) * 100 : null;
}

export interface FourthDownTeamSummary {
    teamId: string;
    /** graded fourth downs where the choice can be read off the play (and, with a threshold, not a near-tie) */
    decisions: number;
    /** of those, how many matched the model's recommendation */
    agreed: number;
    /** win probability (0-1) given up on the disagreements: the recommended option's WP minus the chosen one's, summed */
    wpLost: number;
    /** with a threshold, the readable decisions left out because the pick's gap was under it; otherwise 0 */
    nearTies: number;
}

export interface FourthDownSummaryOptions {
    /** leave out decisions whose fourthDownGap is under this many WP points (NEAR_TIE_WP_POINTS); unset counts all */
    nearTieWpPoints?: number;
}

/**
 * One row per team, in `teamIds` order: its graded fourth downs, how many agreed with the model and the win probability
 * lost where they did not. A disagreement whose WPs the play does not carry still counts as a decision, adding no WP.
 * With `nearTieWpPoints`, a decision whose gap is under it goes to `nearTies` instead; one whose gap cannot be read
 * still counts.
 */
export function fourthDownSummary(
    plays: readonly any[],
    teamIds: readonly (string | number)[],
    { nearTieWpPoints }: FourthDownSummaryOptions = {},
): FourthDownTeamSummary[] {
    const rows = new Map(teamIds.map((id) => [String(id), { teamId: String(id), decisions: 0, agreed: 0, wpLost: 0, nearTies: 0 }]));
    for (const p of plays) {
        if (!isGradedFourthDown(p)) continue;
        const actual = fourthDownDecision(p);
        const row = rows.get(String(p.start?.pos_team?.id));
        if (!actual || !row) continue;
        if (nearTieWpPoints != null) {
            const gap = fourthDownGap(p);
            if (gap != null && gap < nearTieWpPoints - GAP_EPSILON) {
                row.nearTies += 1;
                continue;
            }
        }
        row.decisions += 1;
        const rec = p.fourth_down_recommendation as FourthDownChoice;
        if (rec === actual) {
            row.agreed += 1;
            continue;
        }
        const best = p[WP_KEY[rec]], chosen = p[WP_KEY[actual]];
        if (finite(best) && finite(chosen)) row.wpLost += Math.max(0, best - chosen);
    }
    return [...rows.values()];
}
