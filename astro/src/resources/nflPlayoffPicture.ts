/**
 * The Data API reads behind /nfl/playoff-picture (GoP N15): sdv-db's NFL season snapshots (sdv_db.nfl_season), in the
 * `nfl` schema. `season_sims` and `season_standings` are daily `(season, as_of_date)` snapshots, one row per team, keyed
 * by the ESPN team id. Every probability, seed and rank is the producer's (sdv-py nfl_simulations, nflseedR's model, and
 * nfl_season_standings, the official tiebreakers); the page reads, orders and formats. Reads are strict, so an outage
 * (503) is never mistaken for an empty season.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS as READ_TIMEOUT_MS } from './nbaGames';
import { leagueSource } from '../utils/league';
import type { Snapshot } from '../utils/bracketology';

/** The snapshots move once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** A read that came back empty (a day whose table has not landed, a season not started) is held a minute, not the window. */
const ttlOf = (c: { data?: unknown[] }) => (c?.data?.length ? TTL : 60);
// every read is bounded: a stalled Data API fetch rejects, and the page answers its 503
const read = <T>(table: string, q: Record<string, string>) =>
    retrieveRowsFrom<T>(leagueSource('nfl'), table, q, ttlOf, true, READ_TIMEOUT_MS);
/** One season-day is 32 rows; the cap keeps a bad filter from paging silently. */
const LIMIT = '100';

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

/** The latest snapshot day of `season`, or of any season when it is omitted; null when there is none. */
export async function retrieveLatestNflSnapshot(season?: number): Promise<Snapshot | null> {
    const rows = await read<Snapshot>('season_sims', {
        ...(season != null ? { season: String(season) } : {}), order: '-as_of_date', limit: '1', select: 'season,as_of_date',
    });
    return rows[0] ? { season: Number(rows[0].season), as_of_date: String(rows[0].as_of_date) } : null;
}

/** The sims and standings on one snapshot day. */
export async function retrieveNflSnapshot({ season, as_of_date }: Snapshot): Promise<NflSnapshot> {
    const day = { season: String(season), as_of_date, limit: LIMIT };
    const [sims, standings] = await Promise.all([
        read<NflSimRow>('season_sims', day),
        read<NflStandingRow>('season_standings', day),
    ]);
    return { sims, standings };
}
