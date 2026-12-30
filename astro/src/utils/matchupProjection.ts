/**
 * The projection of a game that is not on the schedule ('bball-matchup-projection', ACC-2026-0504): two teams and a venue,
 * by the pregame card's own arithmetic. Each team's rating and the league's constants come from its newest `rated_priors`
 * rows (sdv-db docs/api.md, rated pregame priors), so nothing here is fitted and a producer refit carries over:
 *   margin = (home rating - away rating) * scale + home court; P(home) = Phi(margin / sd)
 * The pros' scale is the model's possessions / 100; college's is read off a row, as is the sd behind its probability.
 */
import { calculateNormCdf } from './misc';

export type Venue = 'home' | 'away' | 'neutral';
export const parseVenue = (raw: string | null): Venue => (raw === 'away' || raw === 'neutral' ? raw : 'home');

/** The `rated_priors` columns this reads; the `wp_prior_*` ones are the pros' (their card's number). */
export interface PriorRow {
    game_date: string;
    home_team_id: number | string;
    away_team_id: number | string;
    neutral_site: boolean;
    home_rating?: number | null; away_rating?: number | null; home_rank?: number | null; away_rank?: number | null;
    hfa?: number | null; exp_home_margin?: number | null; rated_home_prob?: number | null;
    wp_prior_home_rating?: number | null; wp_prior_away_rating?: number | null; wp_prior_home_rank?: number | null; wp_prior_away_rank?: number | null;
    wp_prior_poss?: number | null; wp_prior_hfa?: number | null; wp_prior_margin_sd?: number | null; wp_prior_exp_home_margin?: number | null; wp_prior_home_prob?: number | null;
}

export interface SideRating { rating: number; rank: number | null }
export interface MatchupModel { scale: number; hfa: number; sd: number }

function usableGame(r: PriorRow) {
    const id = (value: unknown) => (typeof value === 'number' || typeof value === 'string')
        && /^[1-9]\d*$/.test(String(value)) && Number.isSafeInteger(Number(value));
    const day = r.game_date;
    return id(r.home_team_id) && id(r.away_team_id) && String(r.home_team_id) !== String(r.away_team_id)
        && typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day))
        && new Date(day).toISOString().startsWith(day);
}

const newest = (rows: readonly PriorRow[]) => rows.filter(usableGame).sort((a, b) => b.game_date.localeCompare(a.game_date));

/** The team's rating before its newest game in `rows`: today's for a season under way, the last one of a finished season. */
export function sideRating(rows: readonly PriorRow[], espnId: number, pro: boolean): SideRating | null {
    const p = pro ? 'wp_prior_' : '';
    for (const r of newest(rows)) {
        const side = Number(r.home_team_id) === espnId ? 'home' : Number(r.away_team_id) === espnId ? 'away' : null;
        const rating = side && (r as unknown as Record<string, number | null | undefined>)[`${p}${side}_rating`];
        if (side && rating != null && Number.isFinite(rating)) return { rating, rank: (r as unknown as Record<string, number | null | undefined>)[`${p}${side}_rank`] ?? null };
    }
    return null;
}

/** A college team's rating on a day: the one its next game that day or later carries, else its last game's. */
export function ratingOn(rows: readonly PriorRow[], espnId: number, day: string): number | null {
    let best: string | undefined, last: number | null = null;
    for (const r of rows) {
        const rating = Number(r.home_team_id) === espnId ? r.home_rating : Number(r.away_team_id) === espnId ? r.away_rating : null;
        if (rating == null || !Number.isFinite(rating) || !usableGame(r)) continue;
        if (!best || (best < day ? r.game_date > best : r.game_date >= day && r.game_date < best)) {
            best = r.game_date;
            last = rating;
        }
    }
    return last;
}

/** z with Phi(z) = p, for the site's own Phi. */
function zOf(p: number): number {
    let lo = -8, hi = 8;
    for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (calculateNormCdf(mid, 0, 1) < p) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
}

/** The league's constants from its newest usable non-neutral row; null when there is none. */
export function matchupModel(rows: readonly PriorRow[], pro: boolean): MatchupModel | null {
    for (const r of newest(rows)) {
        if (r.neutral_site !== false) continue;
        if (pro) {
            if (r.wp_prior_poss != null && r.wp_prior_hfa != null && r.wp_prior_margin_sd != null
                && [r.wp_prior_poss, r.wp_prior_hfa, r.wp_prior_margin_sd].every(Number.isFinite)
                && r.wp_prior_poss > 0 && r.wp_prior_margin_sd > 0) return { scale: r.wp_prior_poss / 100, hfa: r.wp_prior_hfa, sd: r.wp_prior_margin_sd };
            continue;
        }
        if (r.home_rating == null || r.away_rating == null || r.hfa == null || r.exp_home_margin == null || r.rated_home_prob == null) continue;
        if (![r.home_rating, r.away_rating, r.hfa, r.exp_home_margin, r.rated_home_prob].every(Number.isFinite)) continue;
        const gap = r.home_rating - r.away_rating, z = zOf(r.rated_home_prob);
        // a small gap, a coin flip or a sure thing carries too little to divide by
        if (Math.abs(gap) < 3 || Math.abs(z) < 0.2 || Math.abs(z) > 2.5) continue;
        const scale = (r.exp_home_margin - r.hfa) / gap, sd = r.exp_home_margin / z;
        if (Number.isFinite(scale) && scale > 0 && Number.isFinite(sd) && sd > 0) return { scale, hfa: r.hfa, sd };
    }
    return null;
}

/** Every number from the first team's side: above 0 favors it. */
export interface MatchupProjection {
    venue: Venue;
    ratings: number;
    court: number;
    margin: number;
    winProb: number;
    /** the middle 80% of final margins */
    low: number;
    high: number;
}

const Z80 = 1.2816;

/** `first` against `second`, at the first team's home, the second's, or neither's. */
export function projectMatchup(first: SideRating, second: SideRating, model: MatchupModel, venue: Venue): MatchupProjection {
    const ratings = (first.rating - second.rating) * model.scale;
    const court = venue === 'neutral' ? 0 : venue === 'home' ? model.hfa : -model.hfa;
    const margin = ratings + court;
    return { venue, ratings, court, margin, winProb: calculateNormCdf(margin, 0, model.sd), low: margin - Z80 * model.sd, high: margin + Z80 * model.sd };
}
