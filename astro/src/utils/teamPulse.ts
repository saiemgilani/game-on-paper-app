/**
 * The strip at the top of a college team page ('cfb-team-pulse'): the next game (or the last one, once the season is over), the
 * team's transfer portal count and what the latest week did to its rating. Pure: routes/teamProfile.ts reads the rows.
 */
import type { SDVGame } from '../resources/sdv';
import type { RatingWeek } from './ratingTrajectory';

/** A game not marked final this long after kickoff is taken as played, so the strip never calls a game under way (or missed by the source) the next one. */
export const PLAYED_AFTER_MS = 4 * 60 * 60 * 1000;
export const PULSE_MAX_AGE = 6 * 60 * 60;

export interface PulseGame {
    gameId: number; opponentId: number; opponent: string; opponentRank: number | null;
    /** 'vs.' at home and on a neutral field */
    side: 'vs.' | 'at'; neutral: boolean; kickoff: string; timeTbd: boolean; note: string | null;
    /** a played game: this team's points first */
    result: { won: boolean | null; pf: number; pa: number } | null;
}
export interface PulsePortal { season: number; losses: number; gains: number; net: number; open: number }
export interface PulseRating { season: number; week: number; rank: number; net: number; fromRank: number | null; fromWeek: number | null }
export interface TeamPulse { game: PulseGame | null; portal: PulsePortal | null; rating: PulseRating | null }

const at = (g: SDVGame): number => Date.parse(g.start_date);
const played = (g: SDVGame): boolean => g.completed === true && g.home_points != null && g.away_points != null;

/** The team's next game by kickoff; the last played one when nothing is scheduled; null when the season has neither. */
export function pulseGame(games: SDVGame[], teamId: number, now: number): PulseGame | null {
    const dated = games.filter((g) => Number.isFinite(at(g))).toSorted((a, b) => at(a) - at(b));
    const game = dated.find((g) => !played(g) && at(g) + PLAYED_AFTER_MS > now) ?? dated.findLast(played);
    if (!game) return null;
    const home = Number(game.home_id) === teamId;
    const [pf, pa] = home ? [game.home_points, game.away_points] : [game.away_points, game.home_points];
    return {
        gameId: Number(game.game_id), opponentId: Number(home ? game.away_id : game.home_id), opponent: home ? game.away_team : game.home_team,
        opponentRank: (home ? game.away_rank : game.home_rank) ?? null, side: home || game.neutral_site ? 'vs.' : 'at', neutral: game.neutral_site === true,
        kickoff: game.start_date, timeTbd: game.start_time_tbd === true, note: game.notes?.trim() || null,
        result: played(game) ? { won: pf === pa ? null : pf > pa, pf, pa } : null,
    };
}

/** The latest rated week against the last one before the team's latest counted game, so a week off does not read as no change; null when no
 *  week has a rating and a rank. */
export function pulseRating(rows: RatingWeek[], season: number): PulseRating | null {
    const rated = rows.filter((r) => r.adj_net != null && r.net_rank != null).toSorted((a, b) => a.through_week - b.through_week);
    const last = rated.at(-1);
    if (!last) return null;
    const before = rated.findLast((r) => r.through_week < last.through_week && (r.games == null || last.games == null || r.games < last.games));
    return { season, week: last.through_week, rank: last.net_rank!, net: last.adj_net!, fromRank: before?.net_rank ?? null, fromWeek: before?.through_week ?? null };
}

/** Seconds the page may be held: six hours, or less when the next game would be over before then. */
export function pulseMaxAge(game: PulseGame | null, now: number): number {
    if (!game || game.result) return PULSE_MAX_AGE;
    return Math.min(PULSE_MAX_AGE, Math.max(60, Math.floor((Date.parse(game.kickoff) + PLAYED_AFTER_MS - now) / 1000)));
}

/** "Fri, Jan 1, 12:00 PM ET"; a game with no time set gives its day alone. */
export function kickoffText(iso: string, timeTbd: boolean): string {
    const day = { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' } as const;
    // the runtime's narrow no-break space before AM/PM is not the site's
    return timeTbd ? `${new Date(iso).toLocaleString('en-US', day)}, time TBD`
        : `${new Date(iso).toLocaleString('en-US', { ...day, hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ')} ET`;
}
