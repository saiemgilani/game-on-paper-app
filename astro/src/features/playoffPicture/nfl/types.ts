export interface NflSimRow {
    season: number;
    as_of_date: string;
    /** ESPN team id */
    team_id: number;
    /** nflverse abbreviation */
    team: string;
    /** 'AFC' / 'NFC' */
    conference: string;
    /** 'AFC East' .. 'NFC West' */
    division: string;
    wins: number;
    losses: number;
    ties: number;
    games_remaining: number;
    /** the Elo rating the sim starts the team from */
    elo: number | null;
    proj_wins: number;
    proj_losses: number;
    proj_ties: number;
    proj_wins_sd: number | null;
    proj_wins_p10: number | null;
    proj_wins_p90: number | null;
    /** Monte Carlo error of proj_wins */
    proj_wins_se: number | null;
    p_division: number | null;
    /** p_seed_1 .. p_seed_7 (p_seed_7 null before 2020): the final conference seed */
    [seed: `p_seed_${number}`]: number | null;
    mean_seed: number | null;
    /** the 1 seed from 2020 (seeds 1-2 before): straight to the divisional round */
    p_bye: number | null;
    p_playoffs: number | null;
    /** Monte Carlo error of p_playoffs */
    p_playoffs_se: number | null;
    /** reach the divisional round, the conference championship, the Super Bowl; win it */
    p_divisional: number | null;
    p_conference: number | null;
    p_super_bowl: number | null;
    p_champion: number | null;
    p_pick_1: number | null;
    p_pick_top5: number | null;
    mean_pick: number | null;
    n_sims: number;
}

export interface NflStandingRow {
    season: number;
    as_of_date: string;
    team_id: number;
    team: string;
    conference: string;
    division: string;
    games: number;
    wins: number;
    losses: number;
    ties: number;
    /** a tie counts half */
    win_pct: number | null;
    points_for: number | null;
    points_against: number | null;
    point_diff: number | null;
    division_rank: number | null;
    division_leader: boolean | null;
    /** the official conference seed, 1-16 */
    seed: number;
    /** the tiebreaker that placed the team in its division / conference, null when the record alone did */
    div_tie_broken_by: string | null;
    conf_tie_broken_by: string | null;
    /** games behind the conference's seed 1 */
    games_back: number | null;
}

export interface NflSnapshot {
    sims: NflSimRow[];
    standings: NflStandingRow[];
}
