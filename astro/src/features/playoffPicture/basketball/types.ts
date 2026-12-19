export interface ProSimRow {
    season: number;
    as_of_date: string;
    /** stats.nba.com / stats.wnba.com team id */
    team_id: number;
    /** 'East' / 'West'; the WNBA's one table says 'WNBA' */
    conference: string | null;
    division: string | null;
    wins: number;
    losses: number;
    games_remaining: number;
    adj_net_rtg: number | null;
    adj_net_rtg_sd: number | null;
    proj_wins: number;
    proj_losses: number;
    proj_wins_sd: number | null;
    proj_wins_p10: number | null;
    proj_wins_p90: number | null;
    /** Monte Carlo error of proj_wins */
    proj_wins_se: number | null;
    /** NBA only */
    p_division: number | null;
    /** p_seed_1 .. p_seed_15: the finish in the conference (NBA) or the league (WNBA) */
    [seed: `p_seed_${number}`]: number | null;
    mean_seed: number | null;
    p_top4: number | null;
    /** NBA only */
    p_top6: number | null;
    /** NBA only: seeds 7-10 */
    p_play_in: number | null;
    p_playoffs: number | null;
    /** Monte Carlo error of p_playoffs */
    p_playoffs_se: number | null;
    p_lottery: number | null;
    /** null when the league has no published lottery chances for that many teams */
    p_pick_1: number | null;
    p_drawn_pick: number | null;
    mean_pick: number | null;
    n_sims: number;
}

export interface ProStandingRow {
    season: number;
    as_of_date: string;
    team_id: number;
    conference: string | null;
    division: string | null;
    games: number;
    wins: number;
    losses: number;
    win_pct: number | null;
    point_diff: number | null;
    /** 1 = the division winner (the WNBA's one 'division' is the league) */
    division_rank: number | null;
    division_leader: boolean | null;
    /** the official tiebreak seed: in the conference (NBA) or the league (WNBA), 1 = best */
    seed: number;
    /** games behind the seed-1 team */
    games_back: number | null;
}

export interface LotteryOddsRow {
    season: number;
    /** 1 = the worst record */
    lottery_slot: number;
    chances: number | null;
    pick: number;
    probability: number | null;
}

export interface ProSnapshot {
    sims: ProSimRow[];
    standings: ProStandingRow[];
    lottery: LotteryOddsRow[];
}
