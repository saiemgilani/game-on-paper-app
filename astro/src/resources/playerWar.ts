/**
 * The Data API reads behind the player page's Value panel (BB-G27, behind 'bball-war'):
 * - WAR and VORP: sdv-db's `player_war` in the league's season schema (`nba_stats` / `wnba_stats` keyed by the stats.nba.com /
 *   stats.wnba.com person id, `mbb` / `wbb` by ESPN's athlete id as text; sdv-db #202, from sportsdataverse-py #1114 BB-D26),
 *   one regular-season row per player-season: rating, VORP and WAR with its 90% interval (`war_lo` / `war_hi`), and the
 *   producer's `_rank` / `_pct`;
 * - EPV added: `epv_player_seasons` in the same schemas (sdv-db #223, GOP Q39), one row per player-season from 2021-22:
 *   his epv_player_games summed by the producer (the regular season for the pros, every game in college), with the
 *   producer's `epv_own_rank` / `epv_own_pct`.
 * Every number is the producer's (rule B6): the panel reads and formats. Reads are strict and bounded by the game page's
 * read timeout, so an outage or a stall is the panel's "unavailable" line, never "no rows".
 */
import { playerStanding } from '../utils/playerWar';
import { seasonRow } from './sdv/footballChecks';
import { retrieveRowsFrom, SDVRequestError, PLAYER_READ_TIMEOUT_MS } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { leagueSource, type BasketballLeague } from '../utils/league';

/** The season products move once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** One row per player-season; the cap keeps a bad filter from paging. */
const WAR_LIMIT = '5';
/** The EPV tables' first season in every league (the booster's first training season): 2021-22. */
export const EPV_FIRST_SEASON = 2022;

/** Whether the season has EPV tables at all: every league from 2021-22. Earlier seasons spend no read. */
export const hasEpv = (_league: BasketballLeague, season: number) => season >= EPV_FIRST_SEASON;

/** One `player_war` row. The pros add `rating_` / `war_` `bpm`, `rapm` and `boban` (the headline is their mean). */
export interface PlayerWarRow {
    season: number;
    player_id: number | string;
    player_name: string | null;
    /** how many teams he played for */
    teams: number | null;
    min: number | null;
    /** on-court possessions, offensive plus defensive over 2 */
    poss: number | null;
    /** points per 100 possessions above a league-average player */
    rating: number | null;
    vorp: number | null;
    war: number | null;
    /** a nominal 90% interval from a bootstrap over each team-season's games */
    war_lo: number | null;
    war_hi: number | null;
    vorp_rank: number | null;
    vorp_pct: number | null;
    war_rank: number | null;
    war_pct: number | null;
    rating_bpm?: number | null;
    rating_rapm?: number | null;
    rating_boban?: number | null;
    war_bpm?: number | null;
    war_rapm?: number | null;
    war_boban?: number | null;
}

/** One `epv_player_seasons` row: EPV added on his own events and the on-court EPV +/-, over his season's games. */
export interface EpvPlayerSeasonRow {
    season: number;
    player_id: number | string;
    team_id: number | null;
    teams: number | null;
    /** the games summed: the regular season for the pros, every game in college */
    games: number | null;
    epv_own: number | null;
    own_actions: number | null;
    off_epv_on: number | null;
    def_epv_on: number | null;
    epv_on: number | null;
    /** 1 = most EPV added; with the percentile, the producer's (a 10-player cohort floor) */
    epv_own_rank: number | null;
    epv_own_pct: number | null;
}

const valueColumns = {
    player_war: ['war', 'war_lo', 'war_hi', 'vorp', 'rating'],
    epv_player_seasons: ['epv_own', 'own_actions', 'off_epv_on', 'def_epv_on', 'epv_on'],
};

// Both panels consume a single producer summary, even for a player traded midseason.
function read<T>(league: BasketballLeague, table: keyof typeof valueColumns, season: number, personId: number) {
    const query = { season: String(season), player_id: String(personId), limit: WAR_LIMIT };
    return retrieveRowsFrom<T>(leagueSource(league), table, query, TTL, true, NBA_READ_TIMEOUT_MS,
        seasonRow(season, 'player_id', personId, valueColumns[table]));
}

/** His `player_war` rows (one, or none before the season's build), every column: the pros' per-source spread rides along. */
export function retrievePlayerWar(league: BasketballLeague, season: number, personId: number): Promise<PlayerWarRow[]> {
    return read<PlayerWarRow>(league, 'player_war', season, personId);
}

/** His `epv_player_seasons` row (one, or none before the season's build). Call only when hasEpv. */
export async function retrievePlayerEpv(league: BasketballLeague, season: number, personId: number): Promise<EpvPlayerSeasonRow[]> {
    const rows = await read<EpvPlayerSeasonRow>(league, 'epv_player_seasons', season, personId);
    return rows.map(row => {
        const { games, own_actions: actions, off_epv_on: offense, def_epv_on: defense, epv_on: net } = row;
        const standing = playerStanding(row.epv_own, row.epv_own_rank, row.epv_own_pct);
        // Keep the producer's own-event value when just the on-court split disagrees.
        const disagrees = offense != null && defense != null && net != null && (offense - defense).toFixed(1) !== net.toFixed(1);
        return {
            ...row,
            games: games != null && Number.isSafeInteger(games) && games > 0 ? games : null,
            own_actions: actions != null && Number.isSafeInteger(actions) && actions >= 0 ? actions : null,
            epv_own_rank: standing.rank,
            epv_own_pct: standing.pct,
            epv_on: disagrees ? null : net,
        };
    });
}

/**
 * One `nfl.player_war` row ('nfl-player-war'; sdv-db #415 from the `nfl_player_war` release, sportsdataverse-py
 * nfl_player_war): one regular-season row per QB, RB, WR and TE season from 2006, keyed by his gsis id. Every column the
 * table carries; the interval columns are null when `n_boot` is 0.
 */
export interface NflPlayerWarRow {
    season: number;
    /** gsis id */
    player_id: string;
    player_name: string | null;
    position: string | null;
    team: string | null;
    /** QBs; 0 for others */
    pass_attempts: number | null;
    sacks: number | null;
    /** scrambles included, sacks excluded */
    rush_attempts: number | null;
    /** RBs, WRs and TEs; 0 for QBs */
    targets: number | null;
    replacement_passer: boolean | null;
    replacement_receiver: boolean | null;
    replacement_rusher: boolean | null;
    /** win probability added per pass or target (air yards, yards after catch) and per rush */
    air_ipa: number | null;
    yac_ipa: number | null;
    rush_ipa: number | null;
    air_war: number | null;
    yac_war: number | null;
    rush_war: number | null;
    /** the three parts summed */
    war: number | null;
    war_sd: number | null;
    /** 2.5th and 97.5th percentiles over the drive resamples */
    war_lower: number | null;
    war_upper: number | null;
    n_boot: number | null;
}

/**
 * His `nfl/player_war` row for a season (one, or none: a defender, a season before 2006, or before the build). Strict and
 * bounded like the page's other reads, so an outage throws; a 404 is the route not being served yet, which reads as no row
 * (as the percentile routes do), not as an outage.
 */
export async function retrieveNflPlayerWar(season: number, gsisId: string | undefined): Promise<NflPlayerWarRow[]> {
    return gsisId ? footballWar<NflPlayerWarRow>('nfl', season, gsisId) : [];
}

/**
 * One `cfb.player_war` row ('cfb-player-war'; the `cfb_player_war` release, sportsdataverse-py cfb_player_war): one
 * regular-season row per rated FBS player season, keyed by his ESPN id. `model_set` says which parts it carries: 'qb'
 * (2004-2013, QBs only) and 'pass' (2014-2025) have one pass model, 'split' (from 2026) splits a receiver's into air
 * yards and yards after catch and leaves a QB's `air_*` / `yac_*` null. `pass_war` is there in every season.
 */
export interface CfbPlayerWarRow extends Omit<NflPlayerWarRow, 'player_id'> {
    /** ESPN athlete id */
    player_id: number;
    team_id: number | null;
    model_set: 'qb' | 'pass' | 'split' | null;
    /** FBS teams in the season, the replacement level's count */
    n_teams: number | null;
    /** win probability added per pass or target; null where air and yards after catch are split */
    pass_ipa: number | null;
    pass_war: number | null;
}

/** Preserve the NFL's optional lookup. A missing college table must remain
 *  distinct from a successful empty filtered query for an unranked player. */
async function footballWar<T>(league: 'cfb' | 'nfl', season: number, playerId: string): Promise<T[]> {
    try {
        return await retrieveRowsFrom<T>(leagueSource(league), 'player_war',
            { season: String(season), player_id: playerId, limit: WAR_LIMIT }, TTL, true, PLAYER_READ_TIMEOUT_MS,
            league === 'cfb' ? seasonRow(season, 'player_id', playerId, ['pass_war', 'war']) : undefined);
    } catch (e) {
        if (league === 'nfl' && e instanceof SDVRequestError && e.status === 404) return [];
        throw e;
    }
}

/** His `cfb/player_war` row for a season (one, or none: an unrated position, a receiver before 2014, an FCS season). */
export const retrieveCfbPlayerWar = (season: number, espnId: string | number): Promise<CfbPlayerWarRow[]> =>
    footballWar<CfbPlayerWarRow>('cfb', season, String(espnId));
