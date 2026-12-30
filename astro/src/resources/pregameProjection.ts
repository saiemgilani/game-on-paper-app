/**
 * The Data API read behind BB-G18 (behind 'bball-pregame-projection'): the game's one `{lg}.rated_priors` row (sdv-py#1193,
 * sdv-db#229), the producer's pregame prediction as published. The site computes nothing: the expected margin, the win
 * chance and each side's rating are the producer's (college ratings already carry its preseason prior blend). Keyed by the
 * ESPN game id in all four leagues. Strict: an outage throws, and is never shown as a game with no projection.
 *
 * The pros serve the rated prior (BB-D25, sdv-py#1217, sdv-db#236): the `wp_prior_*` columns, the number the WP chart starts
 * from on a game with no line, rated from opening night and shrunk toward last season. They replace the row's team_strength
 * closed form (`exp_home_margin`, `rated_home_prob`, the ratings, ranks and home term) here, so every reader of this row
 * (the pregame card, the Lines panel, the team schedule) shows one number. College has no rated prior: its row is as published.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { PriorRow } from '../utils/matchupProjection';
import { PRO_LEAGUES, type BasketballLeague } from '../utils/league';

/** The producer rebuilds the table nightly: the season products' window. */
export const RATED_PRIOR_TTL = 6 * 60 * 60;

/** One `rated_priors` row: the columns the card reads (the pros also carry pace, college the raw rating and prior_games). */
export interface RatedPrior {
    season: number;
    game_id: number | string;
    as_of_date: string;
    home_team_id: number | string;
    away_team_id: number | string;
    neutral_site: boolean;
    home_rating: number | null;
    away_rating: number | null;
    home_rank: number | null;
    away_rank: number | null;
    home_games: number | null;
    away_games: number | null;
    hfa: number;
    /** college only: the games the preseason prior is worth (4 men, 3 women) */
    prior_games?: number | null;
    /** null before a side's first game (the pros' opening week; their rated prior has one from opening night) */
    exp_home_margin: number | null;
    rated_home_prob: number | null;
    /** the pros only (sdv-db#236): BB-D25's rated prior; null only for an unmatched ESPN game (All-Star, the Cup final) */
    wp_prior_home_rating?: number | null;
    wp_prior_away_rating?: number | null;
    wp_prior_home_rank?: number | null;
    wp_prior_away_rank?: number | null;
    /** in points; 0 at a neutral site */
    wp_prior_hfa?: number | null;
    wp_prior_exp_home_margin?: number | null;
    wp_prior_home_prob?: number | null;
}

/** The pros' row with the rated prior in the closed form's place; the games played stay (the prior has no count). */
export const servedPrior = (r: RatedPrior): RatedPrior => ({
    ...r,
    home_rating: r.wp_prior_home_rating ?? null,
    away_rating: r.wp_prior_away_rating ?? null,
    home_rank: r.wp_prior_home_rank ?? null,
    away_rank: r.wp_prior_away_rank ?? null,
    hfa: r.wp_prior_hfa ?? r.hfa,
    exp_home_margin: r.wp_prior_exp_home_margin ?? null,
    rated_home_prob: r.wp_prior_home_prob ?? null,
});

/** The game's row, or null when the producer has none (a preseason game, a non-D-I opponent). */
export async function retrieveRatedPrior(league: BasketballLeague, season: number, gameId: string): Promise<RatedPrior | null> {
    const rows = await retrieveRowsFrom<RatedPrior>(BASKETBALL[league].gamesSource, 'rated_priors', { season: String(season), game_id: gameId, limit: '2' },
        RATED_PRIOR_TTL, true, NBA_READ_TIMEOUT_MS);
    if (!rows.length) return null;
    const raw = rows[0];
    if (rows.length !== 1 || raw?.season !== season || String(raw.game_id) !== gameId) throw new Error('Ambiguous basketball prior response');
    const row = PRO_LEAGUES.includes(league) ? servedPrior(raw) : raw;
    const p = row.rated_home_prob;
    if (p != null && (!Number.isFinite(p) || p < 0 || p > 1)) throw new Error('Invalid basketball prior probability');
    // A missing margin keeps a valid probability available to the Lines panel.
    if (row.exp_home_margin != null && !Number.isFinite(row.exp_home_margin)) return { ...row, exp_home_margin: null };
    return row;
}

const MATCHUP_COLS = 'game_date,home_team_id,away_team_id,neutral_site';
const COLLEGE_COLS = `${MATCHUP_COLS},home_rating,away_rating,home_rank,away_rank,hfa,exp_home_margin,rated_home_prob`;
const PRO_COLS = `${MATCHUP_COLS},wp_prior_home_rating,wp_prior_away_rating,wp_prior_home_rank,wp_prior_away_rank,wp_prior_poss,wp_prior_hfa,wp_prior_margin_sd`;

/**
 * The rows behind a matchup's projection ('bball-matchup-projection', utils/matchupProjection.ts): each team's newest home and
 * away rows, and the league's newest non-neutral ones for its constants. A row not yet played carries today's ratings.
 */
export async function retrieveMatchupPriors(league: BasketballLeague, season: number, espnIds: readonly number[]): Promise<{ teams: PriorRow[]; league: PriorRow[] }> {
    const read = (q: Record<string, string>) => retrieveRowsFrom<PriorRow>(BASKETBALL[league].gamesSource, 'rated_priors',
        { season: String(season), ...q, select: PRO_LEAGUES.includes(league) ? PRO_COLS : COLLEGE_COLS, order: '-game_date' }, RATED_PRIOR_TTL, true, NBA_READ_TIMEOUT_MS);
    const [constants, ...teams] = await Promise.all([
        read({ neutral_site: 'false', limit: '25' }),
        ...espnIds.flatMap((id) => (['home_team_id', 'away_team_id'] as const).map((side) => read({ [side]: String(id), limit: '1' }))),
    ]);
    return { teams: teams.flat(), league: constants };
}

/** Every college game's row from one day to another, oldest first: the ratings behind the bracket simulator ('bball-bracket-picker'). */
export function retrievePriorsBetween(league: BasketballLeague, season: number, from: string, to: string): Promise<PriorRow[]> {
    return retrieveRowsFrom<PriorRow>(BASKETBALL[league].gamesSource, 'rated_priors',
        { season: String(season), game_date__gte: from, game_date__lte: to, select: `${MATCHUP_COLS},home_rating,away_rating,hfa,exp_home_margin,rated_home_prob`, order: 'game_date', limit: '6000' },
        RATED_PRIOR_TTL, true, NBA_READ_TIMEOUT_MS);
}
