import type { League } from '../../utils/league';
import { calculateNormCdf } from '../../utils/misc';

// Fitted for THIS input, the team summaries' net_adj_epa, by
// `python -m cfb_model_build.cfb_higher_models fit-pregame --seasons 2014 ... 2025 --holdout 2024 2025`
// in sportsdataverse/cfbfastR-cfb-data ("gop_net_adj_epa" in models/pregame_fit.json):
// margin = scale * (home - away) + hfa off neutral sites, fit on 2014-2023 as-of games.
// Refit 2026-11-26 on the republish under sportsdataverse-py #1300, which drops garbage time by score
// margin from both the opponent fit and a team's own EPA. That widened net_adj_epa (team-game sd
// 0.19 -> 0.23), and it now equals cfb_ratings' adj_net wherever both exist. So this flat fit's
// scale matches sportsdataverse-py's net_points_scale. That library serves a games-played slope
// curve with its own margin_sd, which the CFB projection does not use.
// 2024-25 near-holdout, 1,202 games: these constants never saw it, but the margin rule was chosen on
// walk-forward 2014-2025. MAE 13.08 -> 12.81 (dMAE -0.27, 95% CI -0.40 to -0.15), Brier 0.1956 -> 0.1945
// (a tie), calibration slope 0.777 -> 0.933. The previous scale, 48.459, ran about 20% steep on the
// wider rating. Scored by cfb_higher_models.gop_holdout_compare (cfbfastR-cfb-data 528f025).
// Only leagues with a fit of their own get a projection; the NFL's is NFL_PREGAME_PREDICTION below.
export const SDV_RATINGS_PREDICTION_CONFIG: Partial<Record<League, { net_points_scale: number, hfa_points: number, margin_sd: number }>> = {
    cfb: {
        net_points_scale: 40.3653,
        hfa_points: 2.7625,
        margin_sd: 17.1504
    }
};

// The NFL projection, fit for THIS input too: the team summaries' season-to-date net_adj_epa, rebuilt as of
// each game from earlier weeks only, by sportsdataverse-py tools/models/nfl_prediction/fit_pregame.py
// (NFL_SUMMARY_PREDICTION in sportsdataverse/nfl/nfl_prediction_constants.py; numbers in pregame_constants.json).
// One slope per bucket of the games behind the WEAKER team's rating (valid_games): a two-game rating is far
// noisier than a ten-game one, and one flat slope was overconfident in September and timid in December.
// Behind 'nfl-pregame-projection': only a caller that passes gamesPlayed gets an NFL number.
// Numbers from sportsdataverse-py tools/models/nfl_prediction/pregame_constants.json ("summaries"), sportsdataverse-py#1616.
// Every season 2006-2025, 4,130 games with both teams on 4+ games. Walk-forward 2011-2025 (3,126 games): MAE 10.44
// vs the closing spread's 10.00 and an HFA-only margin's 11.27; Brier 0.221 vs the market's 0.207; calibration slope
// 1.04 (0.94-1.07 per bucket). 2026 weeks 5-13, scored with these (never fit on): MAE 9.85 vs the market's 9.17.
// margin_sd here is sdv-py's win_prob_sd: the probit scale fit by maximum likelihood on the winners, not the
// margin's residual SD (13.64), which left the win probabilities too timid.
// [lo, hi, points per net Adj EPA/play] by games behind the weaker rating; under 4 games there is no projection.
export const NFL_PREGAME_PREDICTION: { slope_by_games: [number, number, number][], hfa_points: number, margin_sd: number } = {
    slope_by_games: [[4, 5, 17.9739], [6, 8, 22.5217], [9, 99, 29.541]],
    hfa_points: 2.1231,
    margin_sd: 12.7683
};

// Mirrors: https://github.com/sportsdataverse/sportsdataverse-py/blob/main/sportsdataverse/cfb/cfb_game_predict.py
// gamesPlayed (the NFL only): the smaller of the two teams' valid_games. Without it the NFL gets no projection.
export function calculatePredictedPointMargin(away_adj_epa?: number, home_adj_epa?: number, neutral_site: boolean = false, league: League = 'cfb', gamesPlayed?: number | null): number | null {
    // null-checks, not falsiness: 0 is a legitimate Net Adj EPA rating
    if (away_adj_epa == null || home_adj_epa == null || !Number.isFinite(away_adj_epa) || !Number.isFinite(home_adj_epa)) {
        return null
    }
    if (league === 'nfl') {
        const bucket = gamesPlayed == null ? undefined : NFL_PREGAME_PREDICTION.slope_by_games.find(([lo, hi]) => gamesPlayed >= lo && gamesPlayed <= hi)
        if (!bucket) return null
        return bucket[2] * (home_adj_epa - away_adj_epa) + (neutral_site ? 0.0 : NFL_PREGAME_PREDICTION.hfa_points)
    }
    const config = SDV_RATINGS_PREDICTION_CONFIG[league]
    if (!config) {
        return null
    }

    const hfa_pts = neutral_site ? 0.0 : config.hfa_points
    return config.net_points_scale * (home_adj_epa - away_adj_epa) + hfa_pts
}

// https://github.com/sportsdataverse/sportsdataverse-py/blob/a19e7f2e89cf428e6d5aec137f18300484c5b2a9/sportsdataverse/cfb/cfb_game_predict.py#L80
export function calculatePredictedWinProb(pred_margin: number | null, league: League = 'cfb'): number | null {
    const config = league === 'nfl' ? NFL_PREGAME_PREDICTION : SDV_RATINGS_PREDICTION_CONFIG[league]
    if (!config || (!pred_margin && pred_margin != 0)) {
        return null;
    }

    return calculateNormCdf(pred_margin, 0, config.margin_sd)
}

// The CFB point total ('cfb-matchup-builder-v2'). Constants ported from sportsdataverse-py
// sportsdataverse/cfb/cfb_prediction_constants.py (CFB_CONSTANTS["modern"]: total_intercept / total_scale /
// total_pace_scale, refit 2026-08-06 on 2017-2023 and checked on a 2024 holdout, n=616, MAE 12.92 vs 13.09 for raw
// pace; pace_blend_k from PredictConfig), formula from sportsdataverse/cfb/cfb_game_predict.py (predict_total and
// cfb_predict_games): total = intercept + scale * (both offenses' adj_off_epa + both defenses' adj_def_epa) +
// pace_scale * game_pace, game_pace = home pace * away pace / the league's average pace. adj_def_epa is EPA allowed
// (lower is better). Each pace is cfb.ratings' off_pace (scrimmage plays per game) shrunk toward the team's previous
// season, w = games / (games + k): the coefficients were fit on that blend, so raw pace would mis-scale the tempo term.
export const CFB_TOTAL_PREDICTION = { total_intercept: 29.2191, total_scale: 12.4216, total_pace_scale: 0.3785, pace_blend_k: 6.0 };

export interface SDVCfbRating { team_id: number | string, adj_off_epa: number, adj_def_epa: number, games: number, off_pace: number }

/** Each team's off_pace shrunk toward its previous season's (`prior`), as cfb_predict_games does; raw without one. */
export function blendedPaces(rows: SDVCfbRating[], prior: SDVCfbRating[]): Map<string, number> {
    const before = new Map(prior.map((r) => [String(r.team_id), r.off_pace]));
    return new Map(rows.map((r) => {
        const p = before.get(String(r.team_id));
        const w = r.games / (r.games + CFB_TOTAL_PREDICTION.pace_blend_k);
        return [String(r.team_id), p == null ? r.off_pace : w * r.off_pace + (1 - w) * p];
    }));
}

/**
 * Expected combined points and pace for one team-season hosting (or meeting) another, from cfb.ratings rows keyed by
 * season (each season and the one before it). Null when either team-season has no rating. The two team-seasons can
 * differ (the builder pairs any two, a what-if): game_pace then divides by the mean of the two seasons' averages.
 */
export function calculatePredictedTotal(home: { teamId: string | number, season: number }, away: { teamId: string | number, season: number }, ratings: Record<number, SDVCfbRating[]>): { total: number, plays: number, homeGames: number, awayGames: number } | null {
    const side = ({ teamId, season }: { teamId: string | number, season: number }) => {
        const paces = blendedPaces(ratings[season] ?? [], ratings[season - 1] ?? []);
        const row = (ratings[season] ?? []).find((r) => String(r.team_id) === String(teamId));
        const pace = paces.get(String(teamId));
        if (!row || pace == null || !paces.size) return null;
        return { row, pace, avg: [...paces.values()].reduce((a, b) => a + b, 0) / paces.size };
    };
    const h = side(home), a = side(away);
    if (!h || !a) return null;
    const c = CFB_TOTAL_PREDICTION;
    const plays = h.pace * a.pace / ((h.avg + a.avg) / 2);
    const total = c.total_intercept + c.total_scale * (h.row.adj_off_epa + h.row.adj_def_epa + a.row.adj_off_epa + a.row.adj_def_epa) + c.total_pace_scale * plays;
    return { total, plays, homeGames: h.row.games, awayGames: a.row.games };
}
