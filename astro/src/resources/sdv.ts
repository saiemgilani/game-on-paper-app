import { URLSearchParams } from "node:url";
import { ALL_TIME_MIN_SAMPLE, CFB_TEAM_METRIC_CATEGORIES, SDV_PLAYER_METRIC_CATEGORIES, SDV_RADAR_COLUMNS, SDV_TEAM_CARD_COLUMNS, SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_UNRANKED_COLUMNS } from "../utils/constants";
import { cleanUpParams } from "../utils/misc";
import { LEAGUES, type League, leagueSource, teamCategoriesFor } from '../utils/league';
import { coachMetricColumns, type CoachRow } from '../utils/coaches';
import { formatRecord } from '../utils/resume';
import { PLAYER_SPLITS, playerBoardSort } from '../utils/players';
import { statSearchQuery } from '../utils/statSearch';
import { earliestFinals, FIRST_FINAL_SPAN, type FinalScoreRow } from '../utils/finalScore';
import { LEDGER_COLUMNS, type LedgerRow } from '../utils/scheduleEffect';
import { PASS_PLAY_COLUMNS, type PassPlay } from '../utils/passDirection';
import { FOURTH_DOWN_COLUMNS, type FourthDownRow } from '../utils/fourthDownHistory';
import { BREAKDOWN_COLUMNS, type BreakdownRow } from '../utils/adjustedBreakdowns';
import { SPECIAL_TEAMS_COLUMNS, type SpecialTeamsRow } from '../utils/specialTeamsPhase';
import { NFL_RATING_WEEK_COLUMNS, RATING_WEEK_COLUMNS, nflRatingWeeks, type RatingWeek } from '../utils/ratingTrajectory';
import { nflverseTeamAbbr } from '../utils/teams';
import { SEASON_USAGE_COLUMNS, SEASON_USAGE_EPA_COLUMN, type SeasonUsageRow } from '../utils/seasonTargetTree';
import { USAGE_COLUMNS, USAGE_MIN_OPPORTUNITIES, type UsageRow } from '../utils/usageBoard';
import { conferenceOptions, type ConferenceOption } from '../utils/conferenceFilter';
import { FPI_WEEK_COLUMNS, type FpiWeek } from '../utils/pregameModels';
import { LADDER_FIRST_SEASON, LADDER_SELECT, type LadderTeamRow } from '../utils/conferenceLadder';

import { readTable, requestTable, requestPlayerIdentity, retrieveRowsFrom, type SdvPin } from './sdv/transport';
import { SDVRequestError, type Row } from './sdv/response';
import type { SDVCfbRating } from './sdv/predictions';

// Keep the existing entry point for routes while the readers move into smaller modules.
export { SDVRequestError } from './sdv/response';
export {
    SDV_META_TIMEOUT_MS, SDV_RETRY_503_MS, SDV_RETRY_JITTER_MS, SDV_RETRY_MIN_LEFT_MS,
    PAYLOAD_MEMO_MAX_CHARS, PAYLOAD_MEMO_MAX_ENTRIES, clearPayloadMemo, payloadMemoStats,
    sdvIngestStamp, sdvPurgeTarget, endpointStamp, sdvPin, type SdvPin,
    retrieveRowsFrom, retrieveRows, retrieveBodyFrom,
} from './sdv/transport';
export * from './sdv/percentiles';
export * from './sdv/predictions';
export * from './sdv/playerSitemap';

const SDV_MAX_LOOKBACK_YEAR = 2004;

export enum SummaryType {
    OVERALL = 'overall',
    PASSING = 'passing',
    RUSHING = 'rushing',
    RECEIVING = 'receiving'
}

export interface SDVAPIResponse<T> {
    data: T[]
    count: number
}

export interface SDVTeamSummary {
    team_id: string
    pos_team: string
    division: string
    conference: string
    season: number
    /** teams in this row's season table, the n its `_rank`s are out of; not yet published by the producer (`teamCountOf` falls back) */
    team_count?: number | null
    plays_off?: number
    playsgame_off?: number
    passrate_off?: number
    rushrate_off?: number
    havoc_off?: number
    explosive_off?: number
    TEPA_off?: number
    EPAplay_off?: number
    EPAdrive_off?: number
    EPAgame_off?: number
    yards_off?: number
    yardsplay_off?: number
    yardsgame_off?: number
    play_stuffed_off?: number
    drives_off?: number
    drivesgame_off?: number
    yardsdrive_off?: number
    playsdrive_off?: number
    success_off?: number
    red_zone_success_off?: number
    third_down_success_off?: number
    third_down_distance_off?: number
    late_down_success_off?: number
    early_down_EPA_off?: number
    start_position_off?: number
    nonExplosiveEpaPerPlay_off?: number
    line_yards_off?: number
    opportunity_rate_off?: number
    playsgame_off_rank?: number
    TEPA_off_rank?: number
    EPAgame_off_rank?: number
    EPAplay_off_rank?: number
    EPAdrive_off_rank?: number
    early_down_EPA_off_rank?: number
    success_off_rank?: number
    yards_off_rank?: number
    yardsplay_off_rank?: number
    yardsgame_off_rank?: number
    drivesgame_off_rank?: number
    yardsdrive_off_rank?: number
    playsdrive_off_rank?: number
    play_stuffed_off_rank?: number
    red_zone_success_off_rank?: number
    third_down_success_off_rank?: number
    late_down_success_off_rank?: number
    third_down_distance_off_rank?: number
    start_position_off_rank?: number
    havoc_off_rank?: number
    explosive_off_rank?: number
    passrate_off_rank?: number
    rushrate_off_rank?: number
    nonExplosiveEpaPerPlay_off_rank?: number
    line_yards_off_rank?: number
    opportunity_rate_off_rank?: number
    plays_def?: number
    playsgame_def?: number
    passrate_def?: number
    rushrate_def?: number
    havoc_def?: number
    explosive_def?: number
    TEPA_def?: number
    EPAplay_def?: number
    EPAdrive_def?: number
    EPAgame_def?: number
    yards_def?: number
    yardsplay_def?: number
    yardsgame_def?: number
    play_stuffed_def?: number
    drives_def?: number
    drivesgame_def?: number
    yardsdrive_def?: number
    playsdrive_def?: number
    success_def?: number
    red_zone_success_def?: number
    third_down_success_def?: number
    third_down_distance_def?: number
    late_down_success_def?: number
    early_down_EPA_def?: number
    start_position_def?: number
    nonExplosiveEpaPerPlay_def?: number
    line_yards_def?: number
    opportunity_rate_def?: number
    playsgame_def_rank?: number
    TEPA_def_rank?: number
    EPAgame_def_rank?: number
    EPAplay_def_rank?: number
    EPAdrive_def_rank?: number
    early_down_EPA_def_rank?: number
    success_def_rank?: number
    yards_def_rank?: number
    yardsplay_def_rank?: number
    yardsgame_def_rank?: number
    drivesgame_def_rank?: number
    yardsdrive_def_rank?: number
    playsdrive_def_rank?: number
    play_stuffed_def_rank?: number
    red_zone_success_def_rank?: number
    third_down_success_def_rank?: number
    late_down_success_def_rank?: number
    third_down_distance_def_rank?: number
    start_position_def_rank?: number
    havoc_def_rank?: number
    explosive_def_rank?: number
    passrate_def_rank?: number
    rushrate_def_rank?: number
    nonExplosiveEpaPerPlay_def_rank?: number
    line_yards_def_rank?: number
    opportunity_rate_def_rank?: number
    TEPA_margin?: number
    EPAplay_margin?: number
    EPAdrive_margin?: number
    EPAgame_margin?: number
    success_margin?: number
    yardsplay_margin?: number
    TEPA_margin_rank?: number
    EPAgame_margin_rank?: number
    EPAdrive_margin_rank?: number
    EPAplay_margin_rank?: number
    success_margin_rank?: number
    yardsplay_margin_rank?: number
    start_position_margin?: number
    start_position_margin_rank?: number
    total_available_yards_off?: number
    total_gained_yards_off?: number
    available_yards_pct_off?: number
    available_yards_pct_off_rank?: number
    total_available_yards_def?: number
    total_gained_yards_def?: number
    available_yards_pct_def?: number
    available_yards_pct_def_rank?: number
    total_available_yards_margin?: number
    total_gained_yards_margin?: number
    available_yards_pct_margin?: number
    total_available_yards_margin_rank?: number
    total_gained_yards_margin_rank?: number
    available_yards_pct_margin_rank?: number
    plays_off_pass?: number
    playsgame_off_pass?: number
    passrate_off_pass?: number
    rushrate_off_pass?: number
    havoc_off_pass?: number
    explosive_off_pass?: number
    TEPA_off_pass?: number
    EPAplay_off_pass?: number
    EPAdrive_off_pass?: number
    EPAgame_off_pass?: number
    yards_off_pass?: number
    yardsplay_off_pass?: number
    yardsgame_off_pass?: number
    play_stuffed_off_pass?: number
    drives_off_pass?: number
    drivesgame_off_pass?: number
    yardsdrive_off_pass?: number
    playsdrive_off_pass?: number
    success_off_pass?: number
    red_zone_success_off_pass?: number
    third_down_success_off_pass?: number
    third_down_distance_off_pass?: number
    late_down_success_off_pass?: number
    early_down_EPA_off_pass?: number
    nonExplosiveEpaPerPlay_off_pass?: number
    line_yards_off_pass?: number
    opportunity_rate_off_pass?: number
    playsgame_off_pass_rank?: number
    TEPA_off_pass_rank?: number
    EPAgame_off_pass_rank?: number
    EPAplay_off_pass_rank?: number
    EPAdrive_off_pass_rank?: number
    early_down_EPA_off_pass_rank?: number
    success_off_pass_rank?: number
    yards_off_pass_rank?: number
    yardsplay_off_pass_rank?: number
    yardsgame_off_pass_rank?: number
    drivesgame_off_pass_rank?: number
    yardsdrive_off_pass_rank?: number
    playsdrive_off_pass_rank?: number
    play_stuffed_off_pass_rank?: number
    red_zone_success_off_pass_rank?: number
    third_down_success_off_pass_rank?: number
    late_down_success_off_pass_rank?: number
    third_down_distance_off_pass_rank?: number
    havoc_off_pass_rank?: number
    explosive_off_pass_rank?: number
    passrate_off_pass_rank?: number
    rushrate_off_pass_rank?: number
    nonExplosiveEpaPerPlay_off_pass_rank?: number
    line_yards_off_pass_rank?: number
    opportunity_rate_off_pass_rank?: number
    plays_def_pass?: number
    playsgame_def_pass?: number
    passrate_def_pass?: number
    rushrate_def_pass?: number
    havoc_def_pass?: number
    explosive_def_pass?: number
    TEPA_def_pass?: number
    EPAplay_def_pass?: number
    EPAdrive_def_pass?: number
    EPAgame_def_pass?: number
    yards_def_pass?: number
    yardsplay_def_pass?: number
    yardsgame_def_pass?: number
    play_stuffed_def_pass?: number
    drives_def_pass?: number
    drivesgame_def_pass?: number
    yardsdrive_def_pass?: number
    playsdrive_def_pass?: number
    success_def_pass?: number
    red_zone_success_def_pass?: number
    third_down_success_def_pass?: number
    third_down_distance_def_pass?: number
    late_down_success_def_pass?: number
    early_down_EPA_def_pass?: number
    nonExplosiveEpaPerPlay_def_pass?: number
    line_yards_def_pass?: number
    opportunity_rate_def_pass?: number
    playsgame_def_pass_rank?: number
    TEPA_def_pass_rank?: number
    EPAgame_def_pass_rank?: number
    EPAplay_def_pass_rank?: number
    EPAdrive_def_pass_rank?: number
    early_down_EPA_def_pass_rank?: number
    success_def_pass_rank?: number
    yards_def_pass_rank?: number
    yardsplay_def_pass_rank?: number
    yardsgame_def_pass_rank?: number
    drivesgame_def_pass_rank?: number
    yardsdrive_def_pass_rank?: number
    playsdrive_def_pass_rank?: number
    play_stuffed_def_pass_rank?: number
    red_zone_success_def_pass_rank?: number
    third_down_success_def_pass_rank?: number
    late_down_success_def_pass_rank?: number
    third_down_distance_def_pass_rank?: number
    havoc_def_pass_rank?: number
    explosive_def_pass_rank?: number
    passrate_def_pass_rank?: number
    rushrate_def_pass_rank?: number
    nonExplosiveEpaPerPlay_def_pass_rank?: number
    line_yards_def_pass_rank?: number
    opportunity_rate_def_pass_rank?: number
    TEPA_margin_pass?: number
    EPAplay_margin_pass?: number
    EPAdrive_margin_pass?: number
    EPAgame_margin_pass?: number
    success_margin_pass?: number
    yardsplay_margin_pass?: number
    TEPA_margin_pass_rank?: number
    EPAgame_margin_pass_rank?: number
    EPAdrive_margin_pass_rank?: number
    EPAplay_margin_pass_rank?: number
    success_margin_pass_rank?: number
    yardsplay_margin_pass_rank?: number
    plays_off_rush?: number
    playsgame_off_rush?: number
    passrate_off_rush?: number
    rushrate_off_rush?: number
    havoc_off_rush?: number
    explosive_off_rush?: number
    TEPA_off_rush?: number
    EPAplay_off_rush?: number
    EPAdrive_off_rush?: number
    EPAgame_off_rush?: number
    yards_off_rush?: number
    yardsplay_off_rush?: number
    yardsgame_off_rush?: number
    play_stuffed_off_rush?: number
    drives_off_rush?: number
    drivesgame_off_rush?: number
    yardsdrive_off_rush?: number
    playsdrive_off_rush?: number
    success_off_rush?: number
    red_zone_success_off_rush?: number
    third_down_success_off_rush?: number
    third_down_distance_off_rush?: number
    late_down_success_off_rush?: number
    early_down_EPA_off_rush?: number
    nonExplosiveEpaPerPlay_off_rush?: number
    line_yards_off_rush?: number
    opportunity_rate_off_rush?: number
    playsgame_off_rush_rank?: number
    TEPA_off_rush_rank?: number
    EPAgame_off_rush_rank?: number
    EPAplay_off_rush_rank?: number
    EPAdrive_off_rush_rank?: number
    early_down_EPA_off_rush_rank?: number
    success_off_rush_rank?: number
    yards_off_rush_rank?: number
    yardsplay_off_rush_rank?: number
    yardsgame_off_rush_rank?: number
    drivesgame_off_rush_rank?: number
    yardsdrive_off_rush_rank?: number
    playsdrive_off_rush_rank?: number
    play_stuffed_off_rush_rank?: number
    red_zone_success_off_rush_rank?: number
    third_down_success_off_rush_rank?: number
    late_down_success_off_rush_rank?: number
    third_down_distance_off_rush_rank?: number
    havoc_off_rush_rank?: number
    explosive_off_rush_rank?: number
    passrate_off_rush_rank?: number
    rushrate_off_rush_rank?: number
    nonExplosiveEpaPerPlay_off_rush_rank?: number
    line_yards_off_rush_rank?: number
    opportunity_rate_off_rush_rank?: number
    plays_def_rush?: number
    playsgame_def_rush?: number
    passrate_def_rush?: number
    rushrate_def_rush?: number
    havoc_def_rush?: number
    explosive_def_rush?: number
    TEPA_def_rush?: number
    EPAplay_def_rush?: number
    EPAdrive_def_rush?: number
    EPAgame_def_rush?: number
    yards_def_rush?: number
    yardsplay_def_rush?: number
    yardsgame_def_rush?: number
    play_stuffed_def_rush?: number
    drives_def_rush?: number
    drivesgame_def_rush?: number
    yardsdrive_def_rush?: number
    playsdrive_def_rush?: number
    success_def_rush?: number
    red_zone_success_def_rush?: number
    third_down_success_def_rush?: number
    third_down_distance_def_rush?: number
    late_down_success_def_rush?: number
    early_down_EPA_def_rush?: number
    nonExplosiveEpaPerPlay_def_rush?: number
    line_yards_def_rush?: number
    opportunity_rate_def_rush?: number
    playsgame_def_rush_rank?: number
    TEPA_def_rush_rank?: number
    EPAgame_def_rush_rank?: number
    EPAplay_def_rush_rank?: number
    EPAdrive_def_rush_rank?: number
    early_down_EPA_def_rush_rank?: number
    success_def_rush_rank?: number
    yards_def_rush_rank?: number
    yardsplay_def_rush_rank?: number
    yardsgame_def_rush_rank?: number
    drivesgame_def_rush_rank?: number
    yardsdrive_def_rush_rank?: number
    playsdrive_def_rush_rank?: number
    play_stuffed_def_rush_rank?: number
    red_zone_success_def_rush_rank?: number
    third_down_success_def_rush_rank?: number
    late_down_success_def_rush_rank?: number
    third_down_distance_def_rush_rank?: number
    havoc_def_rush_rank?: number
    explosive_def_rush_rank?: number
    passrate_def_rush_rank?: number
    rushrate_def_rush_rank?: number
    nonExplosiveEpaPerPlay_def_rush_rank?: number
    line_yards_def_rush_rank?: number
    opportunity_rate_def_rush_rank?: number
    TEPA_margin_rush?: number
    EPAplay_margin_rush?: number
    EPAdrive_margin_rush?: number
    EPAgame_margin_rush?: number
    success_margin_rush?: number
    yardsplay_margin_rush?: number
    TEPA_margin_rush_rank?: number
    EPAgame_margin_rush_rank?: number
    EPAdrive_margin_rush_rank?: number
    EPAplay_margin_rush_rank?: number
    success_margin_rush_rank?: number
    yardsplay_margin_rush_rank?: number
    fbs_class: string
    valid_games?: number
    adj_off_epa?: number
    adj_def_epa?: number
    def_strength_faced?: number
    off_strength_faced?: number
    net_adj_epa?: number
    adj_off_epa_rank?: number
    adj_def_epa_rank?: number
    net_adj_epa_rank?: number
    /** CFBE-5g (cfbfastR-cfb-data #138): whether this season's games were in the Paper Index fit */
    paper_index_span?: 'train' | 'holdout' | 'out_of_span' | null
}

export interface SDVPassingSummary {
    team_id: string
    pos_team: string
    division: string
    conference: string
    season: number
    player_id: number
    passer_player_name: string
    plays: number
    games: number
    team_games: number
    playsgame: number
    TEPA: number
    EPAplay: number
    EPAgame: number
    yards: number
    yardsplay: number
    yardsgame: number
    success: number
    comp: number
    att: number
    comppct: number
    passing_td: number
    sacked: number
    sack_yds: number
    pass_int: number
    detmer: number
    detmergame: number
    dropbacks: number
    sack_adj_yards: number
    yardsdropback: number
    TEPA_rank?: number
    EPAgame_rank?: number
    EPAplay_rank?: number
    success_rank?: number
    comppct_rank?: number
    yards_rank?: number
    yardsplay_rank?: number
    yardsgame_rank?: number
    sack_adj_yards_rank?: number
    yardsdropback_rank?: number
    detmer_rank?: number
    detmergame_rank?: number
    /** the producer's roster group (QB/RB/WR/TE/other); null on ESPN's TEAM line */
    position_group?: string | null
    fbs_class: string
}

export interface SDVRushingSummary {
    team_id: string
    pos_team: string
    division: string
    conference: string
    season: number
    player_id: number
    rusher_player_name: string
    plays: number
    games: number
    team_games: number
    playsgame: number
    TEPA: number
    EPAplay: number
    EPAgame: number
    yards: number
    yardsplay: number
    yardsgame: number
    success: number
    rushing_td: number
    fumbles: number
    TEPA_rank: number
    EPAgame_rank: number
    EPAplay_rank: number
    success_rank: number
    yards_rank: number
    yardsplay_rank: number
    yardsgame_rank: number
    /** the producer's roster group (QB/RB/WR/TE/other); null on ESPN's TEAM line */
    position_group?: string | null
    fbs_class: string
}

export interface SDVReceivingSummary {
    // the per-target rates are null for every receiver in a season where most incompletions name no receiver at ESPN
    // (cfbfastR-cfb-data blanks them; the counts are kept): format them with formatStat, never as a number
    team_id: string
    pos_team: string
    division: string
    conference: string
    season: number
    player_id: number
    receiver_player_name: string
    plays: number
    games: number
    team_games: number
    playsgame: number
    TEPA: number
    EPAplay: number | null
    EPAgame: number
    yards: number
    yardsplay: number | null
    yardsgame: number
    success: number | null
    comp: number
    targets: number
    catchpct: number | null
    passing_td: number
    fumbles: number
    TEPA_rank: number
    EPAgame_rank: number
    EPAplay_rank: number
    success_rank: number
    catchpct_rank: number
    yards_rank: number
    yardsplay_rank: number
    yardsgame_rank: number
    /** the producer's roster group (QB/RB/WR/TE/other); null on ESPN's TEAM line */
    position_group?: string | null
    fbs_class: string
}

export type SDVPlayerSummary = SDVPassingSummary | SDVReceivingSummary | SDVRushingSummary;

export interface SDVQaRow {
    game_id: number | string
    season: number
    source: string | null
    processing_version: string | null
    n_errors: number
    n_warnings: number
    ok: boolean
    failed_rule_ids?: string[] | null
}

function isQaRow(row: Row, season: number): boolean {
    const rules = row.failed_rule_ids;
    return row.season === season && typeof row.ok === 'boolean'
        && (typeof row.game_id === 'string' || typeof row.game_id === 'number') && /^\d+$/.test(String(row.game_id))
        && (row.source === null || typeof row.source === 'string')
        && (row.processing_version === null || typeof row.processing_version === 'string')
        && Number.isInteger(row.n_errors) && Number.isInteger(row.n_warnings)
        && (rules == null || (Array.isArray(rules) && rules.every(id => typeof id === 'string')));
}

export interface SDVQaSeason { rows: SDVQaRow[], ok: boolean }

/** Only a successful empty read indicates an unpublished season. A 404 can mean an unknown table. */
export async function retrieveQaSeason(season: number, league: League = 'cfb'): Promise<SDVQaSeason> {
    if (!LEAGUES[league].sdvEnabled) return { rows: [], ok: true };
    const result = await readTable<SDVQaRow>('qa', {
        source: leagueSource(league), query: new URLSearchParams({ season: String(season) }), cacheTTL: 3600,
        checkTable: ({ data }) => data.every(row => isQaRow(row, season)),
    });
    if (result.kind === 'rows' || result.kind === 'empty') return { rows: result.body.data, ok: true };
    return { rows: [], ok: false };
}

/**
 * `retrieveTeamSummaries`' default columns (it appends each `_rank`): every column
 * the LEAGUE's categories read. The NFL-only categories name columns the cfb table
 * does not have, and one unknown column in `select` is a 400 (every team profile /
 * season team / pregame read went empty).
 */
export function teamSummaryColumns(league: League): string[] {
    return teamCategoriesFor(league).flatMap((p: string) => Object.keys(SDV_TEAM_METRIC_CATEGORIES[p]).concat(SDV_RADAR_COLUMNS[p] ?? []).concat(SDV_TEAM_CARD_COLUMNS[p] ?? []))
}

/**
 * One season baseline row from sdv-db `league_averages`: the distribution of a
 * published metric over its entity rows (teams, qualified players, team-games).
 * `qualifier_min` is the per-team-game gate on player rows (14 / 6.25 / 1.875),
 * null on team rows; `sd` is null when `n` is 1.
 */
export interface SDVLeagueAverage {
    season: number
    level: string
    entity: 'team' | 'player'
    category: string
    metric: string
    mean: number | null
    median: number | null
    sd: number | null
    n: number
    qualifier_min: number | null
}

export async function retrieveLeagueAverages(season: number, filters: { entity?: 'team' | 'player'; category?: string; level?: string } = {}, league: League = 'cfb'): Promise<SDVLeagueAverage[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    // the API defaults to 1000 rows; one season across every level can run past that
    const query: Record<string, string> = { season: String(season), limit: '5000' };
    for (const [k, v] of Object.entries(filters)) if (v) query[k] = v;
    const content = await requestTable<SDVLeagueAverage>('league_averages', { source: leagueSource(league), query: new URLSearchParams(query), cacheTTL: 60 * 60 * 24 });
    return content.data;
}

// this needs to be split into players (passing/rushing/receiving) and teams (team_summaries)
export interface SDVTeamSummaryRequest {
    season?: number
    week?: number // set to 0 for all weeks
    category?: string
    team_id?: string | number
    columns?: string[]
    fbs_class?: string
    maxLookback?: number
    league?: League
    pin?: SdvPin // a stamped render's pin; see requestTable
    withGames?: boolean // also read valid_games: only 'nfl-pregame-projection' and the team page's 'nfl-projected-schedule' ask, so flag-off reads are unchanged
    timeoutMs?: number // a board read's bound (TEAM_BOARD_TIMEOUT_MS); unset, the read waits as it always has
    extraColumns?: string[] // 'leaderboards-v2': columns selected as they are, with no _rank twin (the producer's <metric>_n)
}
export async function retrieveTeamSummaries({ season, week, fbs_class, category, team_id, columns, maxLookback, league = 'cfb', pin, withGames = false, timeoutMs, extraColumns = [] }: SDVTeamSummaryRequest): Promise<SDVTeamSummary[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    if (!season && !category && !team_id) {
        console.error(`failed to retreive remote league data, must provide 'year' AND/OR 'type'`)
        return [];
    }

    // default max lookback to season - 1
    if (!maxLookback && season) {
        maxLookback = (season - 1)
    }

    const payload: Record<string, any> = {};
    let endpoint = "team_summaries";
    if (season) {
        payload["season"] = String(season)
    }

    if (week) {
        if (week > 0) { // sentinel for all weeks
            payload["week"] = String(week)
        }
        endpoint = "team_summaries_weekly"
    }

    if (fbs_class) {
        payload["fbs_class"] = fbs_class
    }

    if (team_id) {
        payload["team_id"] = String(team_id)
    }

    let metric_columns: string[] = []
    if (columns && columns.length > 0) {
        metric_columns = columns
    } else if (category) {
        metric_columns = Object.keys(SDV_TEAM_METRIC_CATEGORIES[category]).concat(SDV_RADAR_COLUMNS[category]).concat(SDV_TEAM_CARD_COLUMNS[category])
    } else if (!category) {
        metric_columns = teamSummaryColumns(league)
    } else {
        throw Error(`Category ${category} not implemented`)
    }
    const category_columns: string[] = metric_columns.concat(metric_columns.map(m => `${m}_rank`))

    // withGames: the games behind a rating set the NFL projection's slope (NFL_PREGAME_PREDICTION)
    payload["select"] = (["pos_team", "team_id", "season", "conference", "division", "fbs_class"].concat(week ? ["week"] : []).concat(withGames ? ["valid_games"] : []).concat([...new Set(category_columns)]).concat(extraColumns)).join(",");
    payload["limit"] = 150;

    try {        
        const content = await requestTable<SDVTeamSummary>(endpoint, {
            source: leagueSource(league), query: new URLSearchParams(payload),
            cacheTTL: 60 * 60 * 24 * 3, timeoutMs, pin,
        });
        return content.data;
    } catch (err) {
        console.error(`could not find team summary data from SDV in ${season}, checking ${(season || 0) - 1}`)
        if (err) {
            console.error(`ERROR while loading team summaries from SDV: ${err}`);
            return [];
        } else if (!season) {
            return [];
        } else if ((season >= SDV_MAX_LOOKBACK_YEAR) && ((season - 1) < (maxLookback || SDV_MAX_LOOKBACK_YEAR))) {
            return [];
        } else {
            return await retrieveTeamSummaries({ season: (season - 1), category, week, team_id, columns, maxLookback, league, pin, withGames, timeoutMs, extraColumns });
        }
    }
}

/**
 * CFBE-1g, the 'cfb-drive-efficiency' board: the category's team_summaries columns (points per drive, drives per
 * game, strength faced, each with its producer `_rank`) joined on team_id to cfb.ratings' opponent-adjusted drive
 * rating (`fei_*` and their ranks). Both tables are the season's FBS population, so the join is inner: a team
 * missing from either has no drive rating to show. Nothing is computed here; every value and rank is the API's.
 */
export const DRIVE_RATING_COLUMNS = ['fei_off', 'fei_def', 'fei_net'];
/** Ranks in the order asked (1 first), ties taking their average rank as the producers' `_rank` columns do; a non-number gets none. */
export function averageRanks(values: unknown[], higherFirst: boolean): (number | undefined)[] {
    const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    // ponytail: O(n^2), a board is at most ~140 teams
    return values.map((v) => typeof v === 'number' && Number.isFinite(v)
        ? 1 + nums.filter((q) => (higherFirst ? q > v : q < v)).length + (nums.filter((q) => q === v).length - 1) / 2
        : undefined);
}
function rankColumn(rows: Record<string, any>[], key: string, higherFirst: boolean): void {
    averageRanks(rows.map((r) => r[key]), higherFirst).forEach((rank, i) => { if (rank !== undefined) rows[i][`${key}_rank`] = rank; });
}
// [column, higher first]: the order the college producers rank them in (fewer points allowed, and the stingiest defenses
// faced, lead; utils/misc.ts shouldInvertSortForMetric)
const NFL_DRIVE_RANKED: readonly (readonly [string, boolean])[] = [
    ['pts_per_drive_margin', true], ['pts_per_drive_off', true], ['pts_per_drive_def', false],
    ['def_strength_faced', false], ['off_strength_faced', true],
];
/**
 * The 'nfl-drive-efficiency' board: nfl.team_summaries' drives per game (with its producer rank) and strength faced,
 * joined on team_id to nfl.team_tendencies' points per drive for and against. The NFL publishes no opponent-adjusted
 * drive rating (fei_*), so the board has none (constants.ts teamBoardColumns), and no rank for points per drive or
 * strength faced: those ranks are worked out here over the 32 teams, in the producers' order. team_tendencies counts the
 * postseason too, team_summaries the regular season only (the board's note says so).
 */
/** A board read's bound: a stalled Data API answer fails the read instead of holding the page. Every team board with a read
 *  of its own (routes/leaderboards.ts prepareTeamBoardRead) is bounded by it (fourth downs by its own CFB_FOURTH_DOWNS_TIMEOUT_MS), so a stall is an empty, uncacheable board (#644).
 *  It bounds the read itself: the ingest-stamp meta check before it (SDV_META_TIMEOUT_MS) adds up to 5 s, so ~20 s worst case. */
export const TEAM_BOARD_TIMEOUT_MS = 10_000;
async function retrieveNflDriveEfficiency(season: number, pin?: SdvPin): Promise<SDVTeamSummary[]> {
    // strict and bounded: a failed, stalled or empty read throws, and the page (routes/leaderboards.ts
    // prepareTeamBoardRead) renders the board empty and uncacheable rather than a board with its points columns blank
    // the pin is team_summaries' own ingest stamp, so only that read carries it (a pin is one table's version)
    type DriveRow = { team_id?: number; pos_team_id?: number; pts_per_drive?: number | null; def_pts_per_drive?: number | null };
    const read = (endpoint: string, select: string, p?: SdvPin) =>
        requestTable<DriveRow>(endpoint, {
            source: leagueSource('nfl'), query: new URLSearchParams({ season: String(season), select, limit: '100' }),
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin: p,
        })
            .then((c) => {
                if (!c.data.length) throw new Error(`nfl ${endpoint} ${season} returned no rows`);
                return c.data;
            });
    const [summaries, tendencies] = await Promise.all([
        read('team_summaries', 'team_id,pos_team,season,conference,division,drivesgame_off,drivesgame_off_rank,def_strength_faced,off_strength_faced', pin),
        read('team_tendencies', 'pos_team_id,pts_per_drive,def_pts_per_drive'),
    ]);
    const byTeam = new Map(tendencies.map((t) => [String(t.pos_team_id), t]));
    const rows = summaries.map((s) => {
        const t = byTeam.get(String(s.team_id));
        const off = t?.pts_per_drive ?? null, def = t?.def_pts_per_drive ?? null;
        return { ...s, pts_per_drive_off: off, pts_per_drive_def: def, pts_per_drive_margin: off != null && def != null ? off - def : null };
    });
    for (const [key, higherFirst] of NFL_DRIVE_RANKED) rankColumn(rows, key, higherFirst);
    return rows as unknown as SDVTeamSummary[];
}
export async function retrieveDriveEfficiency(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    if (league === 'nfl') return retrieveNflDriveEfficiency(season, pin);
    const columns = Object.keys(SDV_TEAM_METRIC_CATEGORIES['drive-efficiency']).filter((c) => !DRIVE_RATING_COLUMNS.includes(c));
    const select = ['team_id', ...DRIVE_RATING_COLUMNS, ...DRIVE_RATING_COLUMNS.map((c) => `${c}_rank`)].join(',');
    const [summaries, ratings] = await Promise.all([
        retrieveTeamSummaries({ season, columns, maxLookback: season, league: 'cfb', timeoutMs: TEAM_BOARD_TIMEOUT_MS, ...(pin ? { pin } : {}) }),
        requestTable('ratings', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select, limit: '150' }),
            cacheTTL: 60 * 60 * 24 * 3, timeoutMs: TEAM_BOARD_TIMEOUT_MS,
        })
            .then((c) => c.data)
            .catch((err: unknown) => { console.error(`ERROR while loading ratings from SDV: ${err}`); return []; }),
    ]);
    const byTeam = new Map(ratings.map((r) => [String(r.team_id), r]));
    return summaries.flatMap((s) => {
        const r = byTeam.get(String(s.team_id));
        return r ? [{ ...s, ...r, team_id: s.team_id }] : [];
    });
}

/**
 * TFD-2g, the 'cfb-defense-vs-position' board: cfb.defense_vs_position's FBS rows (one per defense and position group
 * it faced, QB / RB / WR / TE) become one row per defense, its columns `<group>_<metric>` (`wr_epa_per_play_allowed`).
 * Every value and percentile is the producer's. A column's `_rank` is only the order of the producer's `_pct` for it
 * (higher is the better defense, among FBS defenses with 3+ games), ties taking their average rank as the producers'
 * `_rank` columns do (T-), so the board sorts and shades as the producer ranks. A cell with no percentile (under 3
 * games against that group) has no rank: sorted by that column the board leaves the defense out, as every board
 * leaves out an unranked team; under any other sort the cell shows unshaded. A group the defense never faced has no
 * value, and its cell shows "-".
 */
export const DVP_METRICS = ['epa_per_play_allowed', 'success_rate_allowed', 'rush_yards_per_carry_allowed', 'yards_per_target_allowed'];
export function pivotDefenseVsPosition(rows: Record<string, any>[]): SDVTeamSummary[] {
    const byTeam = new Map<string, Record<string, any>>();
    for (const r of rows) {
        const id = String(r.team_id);
        if (!byTeam.has(id)) byTeam.set(id, { team_id: r.team_id, pos_team: r.pos_team, conference: r.conference });
        const team = byTeam.get(id)!;
        const group = String(r.position_group).toLowerCase();
        for (const m of DVP_METRICS) {
            if (r[m] == null) continue;
            team[`${group}_${m}`] = r[m];
            team[`${group}_${m}_pct`] = r[`${m}_pct`];
        }
    }
    const teams = [...byTeam.values()];
    for (const key of Object.keys(SDV_TEAM_METRIC_CATEGORIES['position-defense'])) {
        averageRanks(teams.map((t) => t[`${key}_pct`]), true).forEach((rank, i) => { if (rank !== undefined) teams[i][`${key}_rank`] = rank; });
    }
    return teams as SDVTeamSummary[];
}
/** The NFL table ('nfl-defense-vs-position') has the same columns and every team, so it reads with no division filter. */
export async function retrieveDefenseVsPosition(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    const select = ['team_id', 'pos_team', 'conference', 'position_group', ...DVP_METRICS, ...DVP_METRICS.map((m) => `${m}_pct`)].join(',');
    const query = new URLSearchParams({ season: String(season), ...(league === 'cfb' ? { division: 'fbs' } : {}), select, limit: '1000' });
    const content = await requestTable<Record<string, any>>('defense_vs_position', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 3, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin });
    return pivotDefenseVsPosition(content.data);
}

/**
 * CFBE-5g, the 'cfb-deserved-wins' board: cfb.team_summaries' Paper Index roll-up as published (cfbfastR-cfb-data
 * #138) -- deserved_wins, luck_wins (wins minus deserved), luck_z, the producer ranks of the two luck columns, the
 * games counted, the wins over those games (paper_index_wins, #188) and the season's fit span (train / holdout /
 * out_of_span). The unranked columns select no `_rank` (retrieveTeamSummaries would ask for one, and an unknown column
 * is a 400). The Data API serves paper_index_wins from sdv-db #291 (2026-12-04); a season whose rows were loaded before
 * the producer published it carries a null there, which the board prints as the dash. Nothing is computed here.
 */
// The 'nfl-deserved-wins' board: nfl.team_summaries publishes no paper_index_wins (nor fbs_class). luck_wins is wins
// minus deserved wins over the same games, so the wins are their sum (KC 2025: 8.07 - 2.07 = 6), rounded off the float
// noise; a tie has no Paper Index row, so the count is whole.
export async function retrieveDeservedWins(season: number, pin?: SdvPin, league: League = 'cfb'): Promise<SDVTeamSummary[]> {
    const nfl = league === 'nfl';
    const columns = Object.keys(SDV_TEAM_METRIC_CATEGORIES['deserved-wins']).filter((c) => !(nfl && c === 'paper_index_wins'));
    const select = ['pos_team', 'team_id', 'season', 'conference', 'division', ...(nfl ? [] : ['fbs_class']), 'paper_index_span', ...columns,
        ...columns.filter((c) => !SDV_TEAM_UNRANKED_COLUMNS.includes(c)).map((c) => `${c}_rank`)].join(',');
    try {
        const content = await requestTable<SDVTeamSummary>('team_summaries', {
            source: leagueSource(league), query: new URLSearchParams({ season: String(season), select, limit: '150' }),
            cacheTTL: 60 * 60 * 24 * 3, timeoutMs: TEAM_BOARD_TIMEOUT_MS, pin,
        });
        const rows = content.data;
        return nfl ? rows.map((r: any) => ({ ...r, paper_index_wins: r.deserved_wins != null && r.luck_wins != null ? Math.round(r.deserved_wins + r.luck_wins) : null })) : rows;
    } catch (err) {
        console.error(`ERROR while loading deserved wins from SDV: ${err}`);
        return [];
    }
}

/**
 * 'cfb-fourth-downs' (and the Plus page's college season board, 'cfb-plus-fourth-downs'): cfb.team_tendencies' fourth-down
 * columns for the season's FBS teams, joined on the ESPN team id to cfb.team_summaries' rows (the season's FBS population,
 * each with its conference). team_tendencies counts a team's every game, FCS opponents and the postseason included, and
 * publishes no rank, so each column's `_rank` is computed here over the FBS teams with a value: 1 the highest, except the
 * two win-probability-left columns, where 1 is the lowest. Ties take their average rank, as the producers' `_rank` columns
 * do. Model Go Rate is fourth_model_go over fourth_decisions; the producer's own rates are the same counts' ratios.
 */
export const CFB_FOURTH_DOWN_READS = ['fourth_decisions', 'fourth_model_go', 'go_rate', 'go_rate_when_model_says_go', 'fourth_agreement_rate',
    'fourth_conversion_rate', 'fourth_wp_left_per_decision', 'fourth_wp_left'];
const FOURTH_DOWN_LOWER_IS_BETTER = ['fourth_wp_left', 'fourth_wp_left_per_decision'];
/** each of the board's two reads gives up after this, and the board says it could not be loaded */
export const CFB_FOURTH_DOWNS_TIMEOUT_MS = 8000;
export function rankCfbFourthDowns(teams: Record<string, any>[], tendencies: Record<string, any>[]): SDVTeamSummary[] {
    const byTeam = new Map(tendencies.map((t) => [String(t.pos_team_id), t]));
    const rows = teams.flatMap((s) => {
        const t = byTeam.get(String(s.team_id));
        if (!t) return [];
        const row: Record<string, any> = { ...s, pos_team_id: t.pos_team_id };
        for (const c of CFB_FOURTH_DOWN_READS) row[c] = typeof t[c] === 'number' && Number.isFinite(t[c]) ? t[c] : null;
        row.fourth_model_go_rate = row.fourth_model_go !== null && row.fourth_decisions > 0 ? row.fourth_model_go / row.fourth_decisions : null;
        return [row];
    });
    // ponytail: O(teams^2) per column, ~136 FBS teams x 8 columns
    for (const key of Object.keys(CFB_TEAM_METRIC_CATEGORIES['fourth-downs'])) {
        const sign = FOURTH_DOWN_LOWER_IS_BETTER.includes(key) ? -1 : 1;
        const vals = rows.filter((r) => r[key] !== null).map((r) => sign * r[key]);
        for (const r of rows) {
            if (r[key] === null) continue;
            const v = sign * r[key];
            r[`${key}_rank`] = 1 + vals.filter((q) => q > v).length + (vals.filter((q) => q === v).length - 1) / 2;
        }
    }
    return rows as SDVTeamSummary[];
}
export async function retrieveCfbFourthDowns(season: number, pin?: SdvPin): Promise<SDVTeamSummary[]> {
    const read = (table: string, select: string[], limit: string, p?: SdvPin) => requestTable(table, {
        source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: select.join(','), limit }),
        cacheTTL: 60 * 60 * 24 * 3, timeoutMs: CFB_FOURTH_DOWNS_TIMEOUT_MS, pin: p,
    })
        .then((c) => c.data)
        .catch((err: unknown) => { console.error(`ERROR while loading ${table} for the ${season} fourth-down board: ${err}`); return []; });
    // the stamp the board shows is team_tendencies' (TeamLeaderboardPage.astro), so only that read is pinned
    const [teams, tendencies] = await Promise.all([
        read('team_summaries', ['pos_team', 'team_id', 'season', 'conference', 'division', 'fbs_class'], '150'),
        read('team_tendencies', ['pos_team_id', ...CFB_FOURTH_DOWN_READS], '400', pin),
    ]);
    return rankCfbFourthDowns(teams, tendencies);
}

/** `filters`: extra equality filters on the table (`{ conference: 'SEC' }`, the conference filter's reads; utils/conferenceFilter.ts). */
export async function retrievePlayerSummaries(season: number, category: SummaryType, team_id?: string | number | null, sortBy?: string, ascending: boolean = false, limit: number = 150, maxLookback = SDV_MAX_LOOKBACK_YEAR, league: League = 'cfb', pin?: SdvPin, filters?: Record<string, string>): Promise<SDVPlayerSummary[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    if (!season && !category) {
        console.error(`failed to retreive remote league data, must provide 'year' AND/OR 'type'`)
        return [];
    }

    const payload: Record<string, any> = {};
    if (season) {
        payload["season"] = String(season)
    }

    if (team_id) {
        payload["team_id"] = String(team_id)
    }

    for (const [k, v] of Object.entries(filters ?? {})) {
        payload[k] = v
    }

    if (sortBy) {
        payload["order"] = ((ascending) ? "" : "-") + sortBy
    }

    payload["limit"] = limit;

    try {        
        if (!Object.values(SummaryType).includes(category)) throw Error(`Category '${category}' not implemented`);
        const content = await requestTable<SDVPlayerSummary>(category, {
            source: leagueSource(league), query: new URLSearchParams(payload), cacheTTL: 60 * 60 * 24 * 3, pin,
        });
        return content.data;
    } catch (err) {
        console.error(`could not find player summary data from SDV in ${season}, checking ${season - 1}`)
        if (err) {
            console.error(`ERROR while loading player summaries from SDV: ${err}`);
            return [];
        } else if (!season) {
            return [];
        } else if ((season >= SDV_MAX_LOOKBACK_YEAR) && ((season - 1) < maxLookback)) {
            return [];
        } else {
            return await retrievePlayerSummaries((season - 1), category, team_id, sortBy, ascending, limit, maxLookback, league, pin, filters);
        }
    }
}

/**
 * The conferences a season's FBS teams played in, from that season's team_summaries (each row
 * carries its team's conference in that season): the options of the leaderboards' conference filter.
 * The NFL's are its two conferences, then its eight divisions ('nfl-leaderboard-division-filter').
 */
export async function retrieveSeasonConferences(season: number, league: League = 'cfb'): Promise<ConferenceOption[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    const nfl = league === 'nfl';
    const query = new URLSearchParams({ season: String(season), select: nfl ? 'team_id,conference,division' : 'team_id,conference', limit: '500' });
    try {
        // a season's membership is fixed once its first game is ingested, so the KV entry's 3 days cannot go stale
        const content = await requestTable<{ team_id: number; conference: string; division?: string }>('team_summaries', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 3 });
        const rows = content.data;
        return nfl ? [...conferenceOptions(rows), ...conferenceOptions(rows, 'division')] : conferenceOptions(rows);
    } catch (err) {
        // no options: the board renders unfiltered (a ?conference= is ignored), never an error page
        console.error(`ERROR while loading the ${season} conference list from SDV: ${err}`);
        return [];
    }
}

/**
 * CFBE-6, the conference ladder (and TFD-4, the conference hub): every FBS team-season since LADDER_FIRST_SEASON with
 * its name, its conference IN THAT SEASON and the three opponent-adjusted EPA/play ratings with their national ranks
 * (LADDER_SELECT), in one read of team_summaries with no season filter (about 2,900 rows in 2026). `null` when the read
 * failed or came back empty, so the page says so instead of drawing an empty ladder; an empty answer is held a minute,
 * not three days, so one bad moment of the API does not stick.
 */
export const LADDER_READ_LIMIT = 5000;
export async function retrieveConferenceLadderRows(pin?: SdvPin): Promise<LadderTeamRow[] | null> {
    const query = new URLSearchParams({ season__gte: String(LADDER_FIRST_SEASON), division: 'fbs', select: LADDER_SELECT, order: 'season', limit: String(LADDER_READ_LIMIT) });
    try {
        const ttl = (c: { data?: unknown[] }) => (c?.data?.length ? 60 * 60 * 24 * 3 : 60);
        const content = await requestTable<LadderTeamRow>('team_summaries', { source: leagueSource('cfb'), query, cacheTTL: ttl, strict: true, timeoutMs: ALL_TIME_TIMEOUT_MS, pin });
        const rows: LadderTeamRow[] | null = content.data.length > 0 ? content.data : null;
        if (rows && rows.length >= LADDER_READ_LIMIT) console.warn(`the conference ladder read hit its ${LADDER_READ_LIMIT}-row limit: raise LADDER_READ_LIMIT`);
        return rows;
    } catch (err) {
        console.error(`ERROR while loading the conference ladder from SDV: ${err}`);
        return null;
    }
}

/**
 * Every team's colours, keyed by team id (the chart builder's player dots): one read of team_info,
 * cached a week as the single-team read is. A failed read is no colours (the dots draw in the theme colour).
 */
export async function retrieveTeamColors(league: League = 'cfb'): Promise<Record<string, { color: string | null; alt_color: string | null }>> {
    if (!LEAGUES[league].sdvEnabled) return {};
    const query = new URLSearchParams({ select: 'team_id,color,alt_color', limit: '2000' });
    try {
        const content = await requestTable<{ team_id: number; color: string | null; alt_color: string | null }>('team_info', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 7 });
        return Object.fromEntries(content.data.map((t) => [String(t.team_id), { color: t.color, alt_color: t.alt_color }]));
    } catch (err) {
        console.error(`ERROR while loading ${league} team colours from SDV: ${err}`);
        return {};
    }
}

/**
 * The query behind the all-time player boards: one read of a season player table
 * with NO season filter, the top 100 rows by `metric`, each qualified in its own
 * season (`<metric>_rank__gte=1`; the producer leaves a non-qualifier's ranks null).
 * A counting metric (dropbacks, carries, catches, targets) has no `_rank` column,
 * so its qualifier is the board's default ranked column, `TEPA_rank`.
 * Seasons before the league's first site season are left out (the NFL tables hold
 * qualified rows from 1999, the site's NFL seasons start in 2002): their season and
 * team links would land on pages the site does not serve, and they would take top-100 places.
 * A rate metric also needs ALL_TIME_MIN_SAMPLE in the season (`dropbacks__gte=150` etc.).
 */
export function allTimePlayerQuery(category: string, metric: string, league: League = 'cfb'): URLSearchParams {
    const qualifier = playerBoardSort(category, metric).ranked ? metric : 'TEPA';
    const q = new URLSearchParams({ order: `-${metric}`, [`${qualifier}_rank__gte`]: '1', season__gte: String(LEAGUES[league].seasons[0]), limit: '100' });
    const floor = ALL_TIME_MIN_SAMPLE[category];
    if (floor && SDV_PLAYER_METRIC_CATEGORIES[category]?.[metric]?.rate) q.set(`${floor.column}__gte`, String(floor.min));
    return q;
}

/** A cold all-time read sorts the whole table; past this the page says the board is unavailable instead of hanging. */
export const ALL_TIME_TIMEOUT_MS = 20_000;

/**
 * The top qualified player-seasons across every season (S17). `null` when the read
 * failed, timed out or answered without a `data` array, so the page can say the board
 * is unavailable rather than show an empty table as the truth.
 */
export async function retrieveAllTimePlayerSeasons({ category, metric, league = 'cfb', pin }:
    { category: SummaryType; metric: string; league?: League; pin?: SdvPin }): Promise<SDVPlayerSummary[] | null> {
    if (!LEAGUES[league].sdvEnabled) return [];
    try {
        // cached 3 days like the season boards: the read sorts the whole table
        const content = await requestTable<SDVPlayerSummary>(category, {
            source: leagueSource(league), query: allTimePlayerQuery(category, metric, league),
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: ALL_TIME_TIMEOUT_MS, pin,
        });
        return content.data;
    } catch (err) {
        console.error(`ERROR while loading all-time ${league} ${category} by ${metric} from SDV: ${err}`);
        return null;
    }
}

/** A row of sdv-db F11 `{league}.player_seasons_wide`: box-score season totals (CFB all games, NFL regular season). */
export interface SDVPlayerSeasonWide {
    season: number
    player_id: string | number
    espn_id: string | null
    player_name: string
    team_id: number | null
    team_abbr: string | null
    games: number | null
    [stat: string]: string | number | null
}

/** The read answers in well under a second (2026-11-02); past this the page says the search is unavailable. */
export const STAT_SEARCH_TIMEOUT_MS = 10_000;

/**
 * Player-seasons meeting every threshold (S15). `null` when the read failed or timed out,
 * so the page can say so instead of showing "no seasons" as the truth.
 */
export async function retrievePlayerSeasonsWide({ filters, league = 'cfb' }: { filters: Record<string, number>; league?: League }): Promise<SDVPlayerSeasonWide[] | null> {
    try {
        return await retrieveRowsFrom<SDVPlayerSeasonWide>(leagueSource(league), 'player_seasons_wide', statSearchQuery(filters), 60 * 60 * 24, true, STAT_SEARCH_TIMEOUT_MS);
    } catch (err) {
        console.error(`ERROR while searching ${league} player_seasons_wide: ${err}`);
        return null;
    }
}

// The largest ranked table is CFB receiving (744 rows in 2025, 538 in 2024); the
// reader throws rather than truncate if a season ever passes this.
const RANKED_ROWS_LIMIT = '2000';

/**
 * Every RANKED row of one season leaderboard table, with only the columns a
 * nearby-rank list reads. `<first metric>_rank__gte=1` drops the non-qualifiers
 * (the producer leaves their ranks null). The URL is the same for every page of
 * that season, so it is one KV entry however many pages read it. Strict: a
 * failed read throws, so the page says the section failed instead of showing
 * an empty list as the truth. Cached 1 day, matching the player season rows
 * (`retrievePlayerSeasons`) it is read alongside.
 */
export async function retrieveRankedRows({ table, season, metrics, idColumns, league = 'cfb' }:
    { table: string; season: number; metrics: string[]; idColumns: string[]; league?: League }): Promise<Record<string, any>[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    const select = [...new Set([...idColumns, 'season', ...metrics, ...metrics.map((m) => `${m}_rank`)])].join(',');
    const query = new URLSearchParams({ season: String(season), select, [`${metrics[0]}_rank__gte`]: '1', order: `${metrics[0]}_rank`, limit: RANKED_ROWS_LIMIT });
    const content = await requestTable(table, { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24, strict: true });
    // A truncated page would silently drop players ranked past the cut.
    if (content.next) throw new Error(`ranked rows: ${league}/${table} ${season} has more than ${RANKED_ROWS_LIMIT} ranked rows`);
    return content.data;
}

/** One season of cfb.ratings, the totals model's inputs; null when the read fails or comes back cut short (the page
 *  then says the score is unavailable and is not cached), [] when the season has no rows. */
export async function retrieveCfbRatings(season: number): Promise<SDVCfbRating[] | null> {
    try {
        const content = await requestTable<SDVCfbRating>('ratings', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: 'team_id,adj_off_epa,adj_def_epa,games,off_pace', limit: '150' }),
            cacheTTL: 60 * 60 * 24 * 3, strict: true,
        });
        // a partial season would skew the league-average pace, so it counts as no read
        return !content.next ? content.data : null;
    } catch (err) {
        console.error(`ERROR while loading cfb ratings ${season}: ${err}`);
        return null;
    }
}

/**
 * One team-season of cfb.team_talent ('pregame-talent'): the talent composite (the last four recruiting classes weighted
 * by stars, sdv-py cfb_roster_talent) and the blue-chip ratio (the share of four- and five-star recruits in those
 * classes). Each rank is 1 + the season's teams above, and `_tied` says another team shares the value (two thirds of the
 * table have a ratio of 0). The table's own talent_rank is a dense rank, which counts distinct values, so it is not read.
 */
export interface SDVTeamTalent {
    team_id: number
    talent_composite: number | null, talent_composite_rank: number | null, talent_composite_tied: boolean
    blue_chip_ratio: number | null, blue_chip_ratio_rank: number | null, blue_chip_ratio_tied: boolean
}
const TEAM_TALENT_LIMIT = 1000;
const TEAM_TALENT_TIMEOUT_MS = 5_000; // an extra table: a stalled read leaves it out instead of holding the page

/**
 * cfb.team_talent for the given teams in one season, keyed by team id; a team with no row is absent. The whole season is
 * read (about 320 rows, every division) so every game that season shares one cached read and both columns can be ranked.
 * Null when the read fails or fills its limit (the API cuts there and still answers `next: null`).
 */
export async function retrieveTeamTalent({ season, team_ids }: { season: number, team_ids: (string | number)[] }): Promise<Record<string, SDVTeamTalent> | null> {
    try {
        const content = await requestTable('team_talent', {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), select: 'team_id,talent_composite,blue_chip_ratio', limit: String(TEAM_TALENT_LIMIT) }),
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_TALENT_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= TEAM_TALENT_LIMIT) return null;
        const rows = content.data as { team_id: number, talent_composite: number | null, blue_chip_ratio: number | null }[];
        const ranked = (key: 'talent_composite' | 'blue_chip_ratio', value: number | null) => typeof value === 'number'
            ? { rank: 1 + rows.filter((r) => typeof r[key] === 'number' && r[key]! > value).length, tied: rows.filter((r) => r[key] === value).length > 1 }
            : { rank: null, tied: false };
        const wanted = new Set(team_ids.map(String));
        const out: Record<string, SDVTeamTalent> = {};
        for (const r of rows) {
            if (!wanted.has(String(r.team_id))) continue;
            const composite = ranked('talent_composite', r.talent_composite), ratio = ranked('blue_chip_ratio', r.blue_chip_ratio);
            out[String(r.team_id)] = {
                team_id: r.team_id,
                talent_composite: r.talent_composite, talent_composite_rank: composite.rank, talent_composite_tied: composite.tied,
                blue_chip_ratio: r.blue_chip_ratio, blue_chip_ratio_rank: ratio.rank, blue_chip_ratio_tied: ratio.tied,
            };
        }
        return out;
    } catch (err) {
        console.error(`ERROR while loading cfb team talent ${season}: ${err}`);
        return null;
    }
}

const PREGAME_MODELS_LIMIT = 100; // a team-season is at most 18 weekly snapshots, and one projection
const PREGAME_MODELS_TIMEOUT_MS = 5_000; // extra tables: a stalled read gives up its table instead of holding the page

/** One team-season of a 'pregame-models' table: `[]` without rows; null when the read fails or fills its limit (the API cuts there and still answers `next: null`). */
async function readTeamSeason<T>(table: string, select: string, { season, team_id }: { season: number, team_id: string | number }): Promise<T[] | null> {
    try {
        const content = await requestTable(table, {
            source: leagueSource('cfb'), query: new URLSearchParams({ season: String(season), team_id: String(team_id), select, limit: String(PREGAME_MODELS_LIMIT) }),
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: PREGAME_MODELS_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= PREGAME_MODELS_LIMIT) throw new Error(`no whole team-season in the answer (${content.data.length} rows)`);
        return content.data as T[];
    } catch (err) {
        console.error(`ERROR while loading cfb ${table} (${season} ${team_id}): ${err}`);
        return null;
    }
}

/** cfb.fpi_weekly: every weekly FPI snapshot of one team-season ('pregame-models'). Which one a page may show is utils/pregameModels.ts pickSnapshot's. */
export const retrieveFpiWeekly = (q: { season: number, team_id: string | number }) => readTeamSeason<FpiWeek>('fpi_weekly', FPI_WEEK_COLUMNS.join(','), q);

/**
 * cfb.recruiting_proj: the season's projected win total ('pregame-models'), a ridge fit on earlier seasons only from what is
 * known in the preseason: talent composite, blue-chip ratio, returning production and prior wins. 2016 on.
 */
export const retrieveRecruitingProjection = (q: { season: number, team_id: string | number }) => readTeamSeason<{ pred_wins: number | null }>('recruiting_proj', 'team_id,pred_wins', q);

export interface SDVTeamScheduleRequest {
    game_id?: string | number
    home_id?: string | number
    away_id?: string | number
    season?: string | number
    season_type?: "regular" | "postseason"
    limit?: number
    league?: League
}

export interface SDVGame {
    game_id: number
    season: number
    week: number
    season_type: string
    start_date: string
    start_time_tbd: boolean
    completed?: boolean
    neutral_site: boolean
    conference_game: boolean
    attendance?: number
    
    venue_id: number
    venue: string
    home_id: number
    home_team: string
    home_abbreviation?: string
    home_conference: string
    home_division: string
    home_points: number
    home_post_win_prob: string
    home_pregame_elo?: number
    home_postgame_elo?: number

    away_id: number
    away_team: string
    away_abbreviation?: string
    away_conference: string
    away_division: string
    away_points: number
    away_post_win_prob: string
    away_pregame_elo?: number
    away_postgame_elo?: number

    // cfb only: the poll rank at kickoff, 1-25, null when unranked
    home_rank?: number | null
    away_rank?: number | null

    excitement_index?: number
    highlights?: string
    notes?: string
}

export async function retrieveTeam(teamId: string | number, league: League = 'cfb'): Promise<SDVTeam | null> {
    if (!LEAGUES[league].sdvEnabled) return null;
    const content = await requestTable<SDVTeam>("team_info", {
        source: leagueSource(league), query: new URLSearchParams({ team_id: String(teamId), limit: "1" }),
        cacheTTL: 60 * 60 * 24 * 7,
    });
    const result = content.data.length == 0 ? null : content.data[0]
    if (!result) {
        return result
    }

    // override GT colors, old gold FTW
    if (teamId == 59) {
        return {
            ...result,
            color: "#b3a369",
            alt_color: "#003057"
        }
    }
    return result
}

export async function retrieveTeamGames(payload: SDVTeamScheduleRequest): Promise<SDVGame[]> {
    const { league = 'cfb', ...rest } = payload;
    if (!LEAGUES[league].sdvEnabled) return [];
    const params = new URLSearchParams(cleanUpParams({...rest, order: "-start_date"}))
    const content = await requestTable<SDVGame>(LEAGUES[league].scheduleTable, { source: leagueSource(league), query: params, cacheTTL: 60 * 60 * 24 });
    return content.data
}

/**
 * A schedule table holds the WHOLE season, unplayed games included -- history is
 * a record of what happened, so a scheduled meeting is not part of it. The
 * filter lives here rather than in `retrieveTeamGames`, which the team-season
 * schedule panels read and which legitimately wants future games.
 */
const wasPlayed = (g: SDVGame): boolean =>
    g.completed === true && g.home_points != null && g.away_points != null;

/**
 * Completed meetings between two teams, oldest first. `season` scopes it to one
 * season -- where a pair can meet more than once (NFL division rivals play twice
 * in the regular season and can meet again in January), so the caller gets every
 * meeting rather than an arbitrary one.
 */
export async function retrieveMatchupHistory(team1Id: string | number, team2Id: string | number, limit: number = 10, league: League = 'cfb', season?: string | number): Promise<SDVGame[]> {
    const scope = season ? { season } : {};
    const schedulePromises: Promise<SDVGame[]>[] = [];
    schedulePromises.push(retrieveTeamGames({ ...scope, home_id: team1Id, away_id: team2Id, limit: limit * 2, league }))
    schedulePromises.push(retrieveTeamGames({ ...scope, home_id: team2Id, away_id: team1Id, limit: limit * 2, league }))

    let events: SDVGame[] = [];
    const scheduleResults = await Promise.all(schedulePromises);
    for (const sched of scheduleResults) {
        events = events.concat(sched)
    }

    return events.filter(wasPlayed).sort((a, b) => a.start_date.localeCompare(b.start_date)).slice(-limit);
}


/**
 * IF-6: every completed game in the league's schedule table tied for the earliest kickoff with
 * this final, either way round (home/away swapped is a second read; a tie needs one). CFB is
 * FBS vs FBS only. Both reads must succeed inside the timeout or the answer is `[]`: a
 * half-answered lookup could miss an earlier game, and the chip must fail closed, never
 * stall or break the header. A failure is `null`, not `[]`: the caller must not cache a
 * chipless render of a game that may be first (`[]` is a real "no match").
 */
export async function retrieveFirstFinal(league: League, homePoints: number, awayPoints: number, timeoutMs = 3000): Promise<FinalScoreRow[] | null> {
    if (!LEAGUES[league]?.sdvEnabled || !FIRST_FINAL_SPAN[league]) return [];
    const pairs = homePoints === awayPoints ? [[homePoints, awayPoints]] : [[homePoints, awayPoints], [awayPoints, homePoints]];
    try {
        const reads = pairs.map(([h, a]) => retrieveRowsFrom<FinalScoreRow>(leagueSource(league), LEAGUES[league].scheduleTable, {
            home_points: String(h), away_points: String(a), completed: 'true',
            ...(league === 'cfb' ? { fbs_game: 'true' } : {}),
            // ponytail: 5 rows covers games sharing the earliest kickoff; more than 5 simultaneous firsts is not a thing
            order: 'start_date', limit: '5', select: 'game_id,start_date',
        }, 60 * 60 * 24, true, timeoutMs));
        return earliestFinals((await Promise.all(reads)).flat());
    } catch (e) {
        console.warn(`first-final lookup failed, no chip: ${e}`);
        return null;
    }
}

export async function retrieveTeamSchedule(season: string | number, teamId: string | number, league: League = 'cfb'): Promise<SDVGame[]> {
    const schedulePromises: Promise<SDVGame[]>[] = [];
    for (const k of ["home_id", "away_id"]) {
        let params: any = { season, league }
        params[k] = teamId
        schedulePromises.push(retrieveTeamGames(params))
    }
    
    let events: SDVGame[] = [];
    const scheduleResults = await Promise.all(schedulePromises);
    for (const sched of scheduleResults) {
        events = events.concat(sched)
    }

    return events;
}

export interface SDVTeam {
    team_id: number
    school: string
    mascot: string
    abbreviation: string
    conference?: string
    division?: string
    classification?: string
    color: string
    alt_color?: string
    logo: string
    logo_2?: string

    grass: boolean
    dome: boolean
}

export interface SDVTeamSeasonInformation {
    team: SDVTeam | null
    events: SDVGame[]
    record?: string
    confRecord?: string
}

export async function retrieveTeamSeasonInformation(season: string | number, teamId: string | number, league: League = 'cfb'): Promise<SDVTeamSeasonInformation> {
    const team = await retrieveTeam(teamId, league)
    const schedule = await retrieveTeamSchedule(season, teamId, league);
    let wins = 0;
    let losses = 0;
    let ties = 0;
    let confWins = 0;
    let confLosses = 0;
    let confTies = 0;
    for (const g of schedule) {
        if (!g.completed) {
            continue;
        }

        if (String(g.home_id) == String(teamId) && g.home_points > g.away_points) {
            wins += 1;
            if (g.conference_game) {
                confWins += 1;
            }
        } else if (String(g.away_id) == String(teamId) && g.home_points < g.away_points) {
            wins += 1;
            if (g.conference_game) {
                confWins += 1;
            }
        } else if (g.home_points != null && g.home_points === g.away_points) {
            // an NFL tie is its own number, never a loss
            ties += 1;
            if (g.conference_game) {
                confTies += 1;
            }
        } else {
            losses += 1;
            if (g.conference_game) {
                confLosses += 1;
            }
        }
    }

    return {
        team,
        events: schedule,
        record: formatRecord({ wins, losses, ties }),
        confRecord: (confLosses + confWins + confTies) > 0 ? formatRecord({ wins: confWins, losses: confLosses, ties: confTies }) : undefined
    }
}

/**
 * One team-game row of `{league}.team_opponent_splits`: the team's offense in
 * that game. CFB covers every game (FCS opponents and the postseason included)
 * and names the opponent; the NFL table is regular season only, with no name.
 */
export interface SDVTeamOpponentSplit {
    season: number
    season_type: number
    week: number
    game_id: number
    team_id: number
    opponent_id: number
    opponent?: string
    is_home: boolean
    points_for: number | null
    points_against: number | null
    plays: number | null
    epa_per_play: number | null
    success_rate: number | null
    // cfb-data #141 / nfl-data #82: null in a season not rebuilt since, absent
    // from a body cached before. pass = dropbacks in the NFL, passes in CFB.
    pass_plays?: number | null
    rush_plays?: number | null
    epa_per_pass?: number | null
    epa_per_rush?: number | null
    success_rate_pass?: number | null
    success_rate_rush?: number | null
}

/**
 * Both sides of every game a team played in a season: its own rows (`team`) and
 * its opponents' rows against it (`opponent`), whose rates are what it allowed.
 * Either read failing is null, never a half-empty pair: a missing side would draw
 * bars with no margin and pass for a complete season.
 */
export async function retrieveTeamOpponentSplits(season: number, teamId: string | number, league: League = 'cfb'): Promise<{ team: SDVTeamOpponentSplit[], opponent: SDVTeamOpponentSplit[] } | null> {
    if (!LEAGUES[league].sdvEnabled) return null;
    const read = async (key: 'team_id' | 'opponent_id'): Promise<SDVTeamOpponentSplit[]> => {
        const content = await requestTable<SDVTeamOpponentSplit>('team_opponent_splits', {
            source: leagueSource(league), query: new URLSearchParams({ season: String(season), [key]: String(teamId) }),
            cacheTTL: 60 * 60 * 24 * 3, strict: true,
        });
        return content.data;
    };
    try {
        const [team, opponent] = await Promise.all([read('team_id'), read('opponent_id')]);
        return { team, opponent };
    } catch (e) {
        console.error(`ERROR while loading team_opponent_splits (${league} ${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'season-target-tree': one team-season's per-game player usage rows (the usage box's player_usage,
 * table `adv_player_usage`), the tree's columns only. A season is ~15 games of ~12 rows; a full page
 * counts as truncated. Null on any failure, so the page drops the panel rather than show a partial sum.
 */
const SEASON_USAGE_LIMIT = 2000;
export async function retrieveTeamSeasonUsage(season: number, teamId: string | number, league: League = 'cfb', withTargetEpa = false): Promise<SeasonUsageRow[] | null> {
    if (!LEAGUES[league].sdvEnabled) return null;
    const read = async (columns: readonly string[]): Promise<SeasonUsageRow[]> => {
        const query = new URLSearchParams({ season: String(season), pos_team_id: String(teamId), select: columns.join(','), limit: String(SEASON_USAGE_LIMIT) });
        const content = await requestTable<SeasonUsageRow>('adv_player_usage', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: SEASON_SPLITS_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= SEASON_USAGE_LIMIT) throw new Error(`more rows than one ${SEASON_USAGE_LIMIT}-row page`);
        return content.data;
    };
    try {
        if (!withTargetEpa) return await read(SEASON_USAGE_COLUMNS);
        try {
            return await read([...SEASON_USAGE_COLUMNS, SEASON_USAGE_EPA_COLUMN]);
        } catch (e) {
            // an API whose schema predates target_epa refuses the select (400): the tree, uncoloured, from today's read
            if (!(e instanceof SDVRequestError && e.status === 400)) throw e;
            console.error(`adv_player_usage refused target_epa (${league} ${season} ${teamId}), reading without it`);
            return await read(SEASON_USAGE_COLUMNS);
        }
    } catch (e) {
        console.error(`ERROR while loading adv_player_usage (${league} ${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * USAGE-LB ('usage-leaderboard'): the season Usage board's rows from sdv-py's `usage_players`, sorted by `sort`
 * (descending), players past the board's opportunity floor only. The college board is FBS players: the table carries
 * every ESPN team, so the read takes a deeper page and keeps the teams `team_summaries` lists for the season (FBS only):
 * 4x is deep enough, as 579 to 592 of the top 600 were FBS players' on every sort of the 2025 board (2026-12-12).
 * That same read names each college row's team by its school alone (`team_summaries.pos_team`, ESPN's `location`:
 * "Georgia Tech", where `usage_players` says "Georgia Tech Yellow Jackets"), as every other college board does
 * (ACC-2026-0381). Null on any failure, so the page shows no rows and is not cached.
 */
export async function retrieveUsageLeaders(season: number, sort: string, league: League = 'cfb', limit = 150, pin?: SdvPin): Promise<UsageRow[] | null> {
    if (!LEAGUES[league].sdvEnabled) return null;
    const college = league === 'cfb';
    const query = new URLSearchParams({ season: String(season), opportunities__gte: String(USAGE_MIN_OPPORTUNITIES), order: `-${sort}`,
        select: USAGE_COLUMNS.join(','), limit: String(college ? limit * 4 : limit) });
    try {
        const [content, fbs] = await Promise.all([
            requestTable<UsageRow>('usage_players', { source: leagueSource(league), query, cacheTTL: 60 * 60 * 24 * 3, strict: true, pin }),
            // under the rows' pin, so a new usage_players ingest re-reads the school map with it
            college ? requestTable<{ team_id: number; pos_team: string | null }>('team_summaries', {
                source: leagueSource(league), query: new URLSearchParams({ season: String(season), select: 'team_id,pos_team', limit: '400' }),
                cacheTTL: 60 * 60 * 24 * 3, strict: true, pin,
            }) : null,
        ]);
        if (!fbs) return content.data.slice(0, limit);
        if (fbs.data.length === 0) throw new Error('no FBS team list');
        const schools = new Map<string, string | null>(fbs.data.map((t) => [String(t.team_id), t.pos_team ?? null]));
        return content.data.filter((r: UsageRow) => schools.has(String(r.pos_team_id))).slice(0, limit)
            .map((r: UsageRow) => ({ ...r, pos_team: schools.get(String(r.pos_team_id)) || r.pos_team }));
    } catch (e) {
        console.error(`ERROR while loading usage_players (${league} ${season} ${sort}): ${e}`);
        return null;
    }
}

/**
 * B2 ('cfb-schedule-effect') and N2.3 ('nfl-schedule-effect'): one team-season's rows of the producer's adjusted-EPA
 * ledger (sdv-py `cfb_adjusted_epa_ledger`, table `team_adjustment_ledger` in the league's schema: cfb, or nfl from
 * nfl-data's nfl_team_adjustment_ledger). Football only. Null on any failure or a non-array body, so the page drops
 * the panel rather than show a partial sum.
 */
export const TEAM_LEDGER_TIMEOUT_MS = 8000;
export async function retrieveTeamAdjustmentLedger(season: number, teamId: string | number, league: League = 'cfb'): Promise<LedgerRow[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        const query = new URLSearchParams({ season: String(season), team_id: String(teamId), select: LEDGER_COLUMNS.join(',') });
        const content = await requestTable<LedgerRow>('team_adjustment_ledger', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_LEDGER_TIMEOUT_MS,
        });
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading team_adjustment_ledger (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'cfb-adjusted-breakdowns': one team-season row of the producer's adjusted breakdowns (sdv-py
 * `cfb_adjusted_breakdowns`, table `adjusted_breakdowns`), the table's columns only: `[]` for a team the season does
 * not rate, null on any failure or a non-array body (the page drops the table either way). College only.
 */
export const TEAM_BREAKDOWNS_TIMEOUT_MS = 8000;
export async function retrieveTeamAdjustedBreakdowns(season: number, teamId: string | number, league: League = 'cfb'): Promise<BreakdownRow[] | null> {
    if (league !== 'cfb' || !LEAGUES[league].sdvEnabled) return null;
    try {
        const query = new URLSearchParams({ season: String(season), team_id: String(teamId), select: BREAKDOWN_COLUMNS.join(',') });
        const content = await requestTable<BreakdownRow>('adjusted_breakdowns', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_BREAKDOWNS_TIMEOUT_MS,
        });
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading adjusted_breakdowns (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'cfb-special-teams-phase': one team-season row of the producer's special teams by phase (sdv-py
 * `cfb_special_teams_phase`, table `special_teams_phase`), the table's columns only: `[]` for a team the season does
 * not rate, null on any failure or a non-array body (the page drops the table either way). College only.
 */
export const TEAM_SPECIAL_TEAMS_TIMEOUT_MS = 8000;
export async function retrieveTeamSpecialTeamsPhase(season: number, teamId: string | number, league: League = 'cfb'): Promise<SpecialTeamsRow[] | null> {
    if (league !== 'cfb' || !LEAGUES[league].sdvEnabled) return null;
    try {
        const query = new URLSearchParams({ season: String(season), team_id: String(teamId), select: SPECIAL_TEAMS_COLUMNS.join(',') });
        const content = await requestTable<SpecialTeamsRow>('special_teams_phase', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_SPECIAL_TEAMS_TIMEOUT_MS,
        });
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading special_teams_phase (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'cfb-rating-trajectory': one team-season's weekly ratings (the producer's `cfb_ratings_weekly`, table
 * `ratings_weekly`), one row per `through_week`, the chart's columns only: `[]` for a team-season with no rows, null on
 * any failure or a non-array body (the page drops the chart either way). The cache key carries the table's ingest
 * stamp, so a re-ingest is read fresh. 'nfl-rating-trajectory': nfl/ratings_weekly, keyed by the nflverse abbreviation
 * and read as the college rows (utils/ratingTrajectory.ts nflRatingWeeks); an id the team index does not hold is `[]`.
 */
export const TEAM_RATINGS_WEEKLY_TIMEOUT_MS = 8000;
export async function retrieveTeamRatingsWeekly(season: number, teamId: string | number, league: League = 'cfb'): Promise<RatingWeek[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    const nfl = league === 'nfl';
    const team = nfl ? nflverseTeamAbbr(teamId) : String(teamId);
    if (team == null) return [];
    try {
        const query = new URLSearchParams({ season: String(season), team_id: team, select: (nfl ? NFL_RATING_WEEK_COLUMNS : RATING_WEEK_COLUMNS).join(',') });
        const options = { source: leagueSource(league), query, cacheTTL: 86_400, strict: true, timeoutMs: TEAM_RATINGS_WEEKLY_TIMEOUT_MS };
        if (nfl) {
            const content = await requestTable<Parameters<typeof nflRatingWeeks>[0][number]>('ratings_weekly', options);
            return nflRatingWeeks(content.data);
        }
        return (await requestTable<RatingWeek>('ratings_weekly', options)).data;
    } catch (e) {
        console.error(`ERROR while loading ratings_weekly (${season} ${teamId}): ${e}`);
        return null;
    }
}

export const TEAM_PASS_PLAYS_TIMEOUT_MS = 8000;
// a team-season is ~300-550 attempts a side; a full page means the read was cut short
export const TEAM_PASS_PLAYS_LIMIT = 3000;

/**
 * 'team-pass-direction': one team-season's pass attempts from the pbp table, its own (`off`, `pos_team_id`) and its
 * opponents' (`def`, `def_pos_team_id`), carrying only `PASS_PLAY_COLUMNS`. Null on any failure, a timeout or a
 * truncated page included, so the page drops the panel rather than chart part of a season. The cache key carries the
 * pbp ingest stamp, so a re-ingest is read fresh. 'nfl-pass-direction': the NFL reads espn_pbp, the ESPN-shaped table
 * built like the college pbp (ESPN team ids, the same columns), as retrieveTeamFourthDowns does; nfl/pbp is the
 * nflverse mirror, with no pos_team_id.
 */
export async function retrieveTeamPassPlays(season: number, teamId: string | number, league: League = 'cfb'): Promise<{ off: PassPlay[], def: PassPlay[] } | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        const [off, def] = await Promise.all([readPassPlays(season, 'pos_team_id', teamId, league), readPassPlays(season, 'def_pos_team_id', teamId, league)]);
        return { off, def };
    } catch (e) {
        console.error(`ERROR while loading pass plays (${season} ${teamId}): ${e}`);
        return null;
    }
}

/**
 * 'player-pass-direction': one passer's season of pass attempts (`passer_player_id`, his ESPN athlete id in both the
 * college pbp and the NFL's espn_pbp), the same read and the same null-on-failure contract as retrieveTeamPassPlays.
 */
export async function retrievePlayerPassPlays(season: number, espnId: string | number, league: League = 'cfb'): Promise<PassPlay[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    try {
        return await readPassPlays(season, 'passer_player_id', espnId, league);
    } catch (e) {
        console.error(`ERROR while loading a passer's pass plays (${season} ${espnId}): ${e}`);
        return null;
    }
}

/** one page of pass attempts keyed on `key`; throws on a failure or a truncated page */
async function readPassPlays(season: number, key: 'pos_team_id' | 'def_pos_team_id' | 'passer_player_id', id: string | number, league: 'cfb' | 'nfl'): Promise<PassPlay[]> {
    const query = new URLSearchParams({ season: String(season), [key]: String(id), pass_attempt: 'true', select: PASS_PLAY_COLUMNS.join(','), limit: String(TEAM_PASS_PLAYS_LIMIT) });
    const content = await requestTable<PassPlay>(league === 'nfl' ? 'espn_pbp' : 'pbp', {
        source: leagueSource(league), query,
        cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_PASS_PLAYS_TIMEOUT_MS,
    });
    // a continuation page, or a full page (the API leaves `next` null on a page cut short by `limit`), is truncated
    if (content.next || content.data.length >= TEAM_PASS_PLAYS_LIMIT) throw new Error(`more rows than one ${TEAM_PASS_PLAYS_LIMIT}-row page for ${key}=${id}`);
    return content.data;
}

export const TEAM_FOURTH_DOWNS_TIMEOUT_MS = 8000;
// a team-season is ~60-120 graded fourth downs (penalty replays included); a full page means the read was cut short
export const TEAM_FOURTH_DOWNS_LIMIT = 1000;

/**
 * 'gop-plus': one team-season's graded fourth downs on offense from the pbp table (start.down 4 with a
 * fourth_down_recommendation, the plays the game page's Fourth Down Bot card grades), carrying only
 * `FOURTH_DOWN_COLUMNS`. The NFL reads espn_pbp ('nfl-fourth-down'): nfl/pbp is the nflverse mirror and has no bot
 * columns, while espn_pbp is the ESPN-shaped table built like the college pbp. Null on any failure, a timeout or a
 * truncated page included, so the page says so rather than list part of a season.
 */
export async function retrieveTeamFourthDowns(season: number, teamId: string | number, league: League = 'cfb'): Promise<FourthDownRow[] | null> {
    if ((league !== 'cfb' && league !== 'nfl') || !LEAGUES[league].sdvEnabled) return null;
    const query = new URLSearchParams({
        season: String(season), pos_team_id: String(teamId), 'start.down': '4', fourth_down_recommendation__isnull: 'false',
        select: FOURTH_DOWN_COLUMNS.join(','), limit: String(TEAM_FOURTH_DOWNS_LIMIT),
    });
    try {
        const content = await requestTable<FourthDownRow>(league === 'nfl' ? 'espn_pbp' : 'pbp', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24, strict: true, timeoutMs: TEAM_FOURTH_DOWNS_TIMEOUT_MS,
        });
        if (content.next || content.data.length >= TEAM_FOURTH_DOWNS_LIMIT) throw new Error(`more rows than one ${TEAM_FOURTH_DOWNS_LIMIT}-row page for team_id=${teamId}`);
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading fourth downs (${season} ${teamId}): ${e}`);
        return null;
    }
}

/** The columns the Team Stats game-set panel sums; the rest of a row is never read there. */
export const SEASON_SPLIT_COLUMNS = ['game_id', 'team_id', 'opponent_id', 'season_type', 'week', 'is_home', 'points_for', 'points_against', 'plays', 'epa_per_play', 'success_rate'];
export const SEASON_SPLITS_TIMEOUT_MS = 10_000;
// the API's default page is 1000 rows; a CFB season is ~1,900
export const SEASON_SPLITS_LIMIT = 5000;

/**
 * Every team-game row of a season ('game-set-filter'): the Team Stats panel's
 * rank population. One season-keyed URL, so one KV entry shared by every team
 * page of the season. Rows carry only `SEASON_SPLIT_COLUMNS`. Null on any
 * failure, a timeout or a truncated page included: a short season would rank
 * the team against part of the field.
 */
export async function retrieveSeasonOpponentSplits(season: number, league: League = 'cfb'): Promise<SDVTeamOpponentSplit[] | null> {
    if (!LEAGUES[league].sdvEnabled) return null;
    const query = new URLSearchParams({ season: String(season), select: SEASON_SPLIT_COLUMNS.join(','), limit: String(SEASON_SPLITS_LIMIT) });
    try {
        const content = await requestTable<SDVTeamOpponentSplit>('team_opponent_splits', {
            source: leagueSource(league), query,
            cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: SEASON_SPLITS_TIMEOUT_MS,
        });
        // the API leaves `next` null on a page cut short by `limit`, so a full page counts as truncated too
        if (content.next || content.data.length >= SEASON_SPLITS_LIMIT) throw new Error(`more rows than one ${SEASON_SPLITS_LIMIT}-row page`);
        return content.data;
    } catch (e) {
        console.error(`ERROR while loading the season's team_opponent_splits (${league} ${season}): ${e}`);
        return null;
    }
}

// ---- head-coach tendencies ------------------------------------------------
// Three season tables the nfl-data / cfb-data producers build from the same
// play-by-play as team_summaries, sharing one metric vocabulary: team_tendencies
// (season x team), coach_tendencies (season x team x head coach) and
// coach_careers (one row per coach, every season pooled -- no season column).
// Read like team_summaries: `select` only columns known to exist (an unknown
// column is a 400 and an empty page), a multi-day KV TTL, [] on any failure.
// No season fallback loop: a season the tables lack renders as "no data".

const COACH_TENDENCIES_TTL = 60 * 60 * 24 * 3;
// cfb coach_careers has 447 head-coach rows (11-02); 400 silently dropped ~47. The API
// leaves `next` null on a page cut short by `limit`, so a full page counts as truncated.
const COACH_ROW_LIMIT = 2000;

export interface SDVTeamTendency extends CoachRow {
    season: number
    pos_team_id: number | string
    pos_team: string
    games: number
    plays: number
    drives: number
}

export interface SDVCoachTendency extends SDVTeamTendency {
    coach: string
    role: string
}

export interface SDVCoachCareer extends CoachRow {
    coach: string
    role: string
    /** comma-joined team display names */
    teams: string
    seasons: number
    first_season: number
    last_season: number
    games: number
    plays: number
    drives: number
}

const TEAM_TENDENCY_KEYS = ['season', 'pos_team_id', 'pos_team', 'games', 'plays', 'drives'];
const COACH_TENDENCY_KEYS = [...TEAM_TENDENCY_KEYS, 'coach', 'role'];
const COACH_CAREER_KEYS = ['coach', 'role', 'teams', 'seasons', 'first_season', 'last_season', 'games', 'plays', 'drives'];

async function requestTendencyTable<T>(table: string, keys: string[], filters: Record<string, string>, columns: string[] | undefined, league: League, timeoutMs?: number, strict = false): Promise<T[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    const metrics = columns && columns.length > 0 ? columns : coachMetricColumns(league);
    const payload: Record<string, string> = {
        ...filters,
        select: [...new Set([...keys, ...metrics])].join(','),
        limit: String(COACH_ROW_LIMIT),
    };
    try {
        const content = await requestTable<T>(table, {
            source: leagueSource(league), query: new URLSearchParams(payload),
            cacheTTL: COACH_TENDENCIES_TTL, strict, timeoutMs,
        });
        const rows = content.data;
        // a truncated board would rank against a partial field: fail loudly, never rank it
        if (rows.length >= COACH_ROW_LIMIT) throw new Error(`${rows.length} rows hit the ${COACH_ROW_LIMIT}-row limit`);
        return rows;
    } catch (err) {
        console.error(`ERROR while loading ${table} from SDV (${JSON.stringify(filters)}): ${err}`);
        // `strict`: the caller must tell a failed read from a team with no rows
        if (strict) throw err;
        return [];
    }
}

export interface SDVSeasonTendencyRequest { season: number; league?: League; columns?: string[] }

export async function retrieveTeamTendencies({ season, league = 'cfb', columns }: SDVSeasonTendencyRequest): Promise<SDVTeamTendency[]> {
    return requestTendencyTable<SDVTeamTendency>('team_tendencies', TEAM_TENDENCY_KEYS, { season: String(season) }, columns, league);
}

/** Head coaches only (`role=HC`); a coordinator row, if the builder ever emits one, never lands on the HC board. */
export async function retrieveCoachTendencies({ season, league = 'cfb', columns }: SDVSeasonTendencyRequest): Promise<SDVCoachTendency[]> {
    return requestTendencyTable<SDVCoachTendency>('coach_tendencies', COACH_TENDENCY_KEYS, { season: String(season), role: 'HC' }, columns, league);
}

/** The team profile waits on this read; past the deadline the page renders without its Head Coaches table. */
export const TEAM_COACH_READ_TIMEOUT_MS = 8000;

/**
 * One team's head-coach seasons, every season (the team profile's Head Coaches table); keys only, no metrics.
 * `null` when the read failed or timed out, so the page can keep that degraded render out of the cache;
 * `[]` is a team with no coach rows.
 */
export async function retrieveTeamCoachSeasons({ team_id, league = 'cfb' }: { team_id: string | number; league?: League }): Promise<SDVCoachTendency[] | null> {
    try {
        // ponytail: `games` stands in for "no metric columns" -- it is already a key, so the select is the keys alone
        return await requestTendencyTable<SDVCoachTendency>('coach_tendencies', COACH_TENDENCY_KEYS, { pos_team_id: String(team_id), role: 'HC' }, ['games'], league, TEAM_COACH_READ_TIMEOUT_MS, true);
    } catch {
        return null; // requestTendencyTable logged it
    }
}

export async function retrieveCoachCareers({ league = 'cfb', columns }: { league?: League; columns?: string[] } = {}): Promise<SDVCoachCareer[]> {
    return requestTendencyTable<SDVCoachCareer>('coach_careers', COACH_CAREER_KEYS, { role: 'HC' }, columns, league);
}

// ---------------------------------------------------------------- player reads
//
// `GET /v1/{league}/players/{espn id}[/seasons|/games|/splits]` (sdv-db #71).
// These are the only reads on the site that must tell "no such player" from
// "player with no rows": the routes 404 on an unknown id, and the page has to
// 404 with them rather than render an identity shell. So they go through
// `requestTable` in strict mode and return `null` for a 404 while letting any other
// failure surface -- an empty page on a bad upstream day would be worse than an
// error, because it would be indexed.

export interface SDVPlayer {
    league: League
    espn_id: string
    player_id: string
    name: string | null
    position: string | null
    jersey: string | number | null
    team_id: string | number | null
    team: string | null
    headshot_url: string | null
    latest_season: number | null
    seasons: number[]
    /** bio, when the league's roster publishes it (sdv-db #74) */
    height?: string | number | null
    weight?: string | number | null
    hometown?: string | null
    /** NFL only */
    gsis_id?: string
    nflverse_ids?: Record<string, string>
    college?: string | null
    draft_year?: number | null
    rookie_season?: number | null
}

export interface SDVPlayerSplit {
    split: string
    plays: number | null
    epa: number | null
    successes: number | null
    epa_per_play: number | null
    success_rate: number | null
}

//: Player and compare pages await these reads; a stalled Data API used to hold the
//: render open until the Worker was killed. A timeout is an SDVRequestError 504.
export const PLAYER_READ_TIMEOUT_MS = 10_000;

async function playerOrNull<T>(read: Promise<T>): Promise<T | null> {
    try {
        return await read;
    } catch (e) {
        if (e instanceof SDVRequestError && e.status === 404) return null;
        throw e;
    }
}

function requestPlayer<T = Record<string, unknown>>(league: League, path: string, query: Record<string, string>, cacheTTL: number) {
    return playerOrNull(requestTable<T>(path, {
        source: leagueSource(league), query: new URLSearchParams(query), cacheTTL, strict: true, timeoutMs: PLAYER_READ_TIMEOUT_MS,
    }));
}

export async function retrievePlayer(espnId: string, league: League = 'cfb'): Promise<SDVPlayer | null> {
    const player = await playerOrNull(requestPlayerIdentity(`players/${espnId}`, {
        source: leagueSource(league), cacheTTL: 86_400, timeoutMs: PLAYER_READ_TIMEOUT_MS,
    }));
    return player as SDVPlayer | null;
}

/** Every season row the player has, all seasons -- the career roll-up needs them all. */
export async function retrievePlayerSeasons(espnId: string, league: League = 'cfb'): Promise<any[]> {
    const content = await requestPlayer(league, `players/${espnId}/seasons`, {}, 60 * 60 * 24);
    return content?.data ?? [];
}

export async function retrievePlayerGames(espnId: string, season: number, league: League = 'cfb'): Promise<any[]> {
    const content = await requestPlayer(league, `players/${espnId}/games`, { season: String(season) }, 60 * 60 * 6);
    return content?.data ?? [];
}

/**
 * Percentile breakpoints for the game-log metrics over EVERY player-game in a
 * league-season (sdv-db `players/games/percentiles`): 101 per metric, 0th..100th.
 *
 * One read per season, not per player -- which is the whole reason it is a season
 * route. It is what lets a game log shade against the league instead of against the
 * player's own season, the only distribution that exists in week 2 (review on #267).
 *
 * `positionGroup` (QB/RB/WR/TE) narrows it to one position's player-games and
 * `minPlays` drops the games under that many plays (`utils/players.ts`
 * GAME_PERCENTILE_MIN_PLAYS). A cohort under the API's minimum is a 404 -> `{}`.
 */
export async function retrievePlayerGamePercentiles(
    season: number, league: League = 'cfb', positionGroup: string | null = null, minPlays = 0,
): Promise<Record<string, number[]>> {
    const query: Record<string, string> = { season: String(season) };
    if (positionGroup) query.position_group = positionGroup;
    if (minPlays > 0) query.min_plays = String(minPlays);
    const content = await requestPlayer(league, 'players/games/percentiles', query, 60 * 60 * 24);
    const out: Record<string, number[]> = {};
    for (const row of (content?.data ?? [])) {
        if (row?.metric && Array.isArray(row?.breaks)) out[String(row.metric)] = row.breaks.map(Number);
    }
    return out;
}

/** The split-percentile population's floor: a player-season needs this many plays in a split to be in it. */
export const SPLIT_PERCENTILE_MIN_PLAYS = 10;

/** The metrics `players/splits/percentiles` ranks; any other row is dropped. */
const SPLIT_PERCENTILE_METRICS = new Set(['plays', 'epa', 'epa_per_play', 'success_rate']);
/** The splits the Situational Splits table renders; any other row is dropped. */
const SPLIT_PERCENTILE_SPLITS = new Set(PLAYER_SPLITS.map((s) => s.key));

/** 101 finite breakpoints in non-decreasing order, or null: a malformed row is skipped, never coerced. */
function percentileBreaks(breaks: unknown): number[] | null {
    if (!Array.isArray(breaks) || breaks.length !== 101) return null;
    for (const [i, b] of breaks.entries()) {
        if (typeof b !== 'number' || !Number.isFinite(b) || (i > 0 && b < breaks[i - 1])) return null;
    }
    return breaks;
}

/**
 * Percentile breakpoints for the Situational Splits metrics over every player-season
 * in a league-season with at least `SPLIT_PERCENTILE_MIN_PLAYS` plays in the split
 * (sdv-db `players/splits/percentiles`): split -> metric -> 101 breaks, 0th..100th.
 * With `positionGroup` (QB/RB/WR/TE; RB includes FB) the population is that roster
 * group's player-seasons only.
 *
 * A split with too few qualifying player-seasons (< 30) is left out by the route
 * (overtime usually is; red zone for a TE group), and a season with none at all is a
 * 404 -> {}: no distribution, the same as `retrievePlayerGamePercentiles`. Only known
 * split and metric names are kept, so a key like `__proto__` never reaches the object.
 */
export async function retrievePlayerSplitPercentiles(
    season: number, league: League = 'cfb', positionGroup: string | null = null,
): Promise<Record<string, Record<string, number[]>>> {
    const query: Record<string, string> = { season: String(season), min_plays: String(SPLIT_PERCENTILE_MIN_PLAYS) };
    if (positionGroup) query.position_group = positionGroup;
    const content = await requestPlayer(league, 'players/splits/percentiles', query, 60 * 60 * 24);
    const out: Record<string, Record<string, number[]>> = {};
    for (const row of (content?.data ?? [])) {
        const split = String(row?.split);
        const metric = String(row?.metric);
        const breaks = percentileBreaks(row?.breaks);
        if (!SPLIT_PERCENTILE_SPLITS.has(split)
            || !SPLIT_PERCENTILE_METRICS.has(metric)
            || !breaks) continue;
        (out[split] ??= {})[metric] = breaks;
    }
    return out;
}

export async function retrievePlayerSplits(espnId: string, season: number, league: League = 'cfb'): Promise<SDVPlayerSplit[]> {
    const content = await requestPlayer<SDVPlayerSplit>(league, `players/${espnId}/splits`, { season: String(season) }, 60 * 60 * 6);
    return content?.data ?? [];
}

/**
 * TFD-13 ('player-profile-tiles'): his season rows of sdv-py's `usage_players` (one per team he played for), the
 * target and share-of-team half of the player page's profile. Both leagues key the table on the ESPN athlete id.
 * Throws on a failed read, so the page is degraded and not cached; none is `[]`.
 */
export async function retrievePlayerUsage(espnId: string, season: number, league: League = 'cfb'): Promise<UsageRow[]> {
    const content = await requestPlayer<UsageRow>(league, 'usage_players', { season: String(season), player_id: String(espnId) }, 60 * 60 * 6);
    return content?.data ?? [];
}

/**
 * gsis id -> ESPN athlete id, through the already-ingested nflverse crosswalk.
 * The NFL season leaderboard tables key on gsis, so their rows can only link to
 * a player page by way of this: `/nfl/players/00-0031381` resolves once and
 * redirects to the canonical `/nfl/players/16800`.
 */
export async function resolveEspnAthleteId(gsisId: string): Promise<string | null> {
    // strict, so an upstream failure THROWS rather than arriving as `{ data: [] }`
    // and reading like "no such player" -- the caller answers the two differently
    const content = await requestPlayer('nfl', 'players', { gsis_id: gsisId, select: 'gsis_id,espn_id', limit: '1' }, 60 * 60 * 24 * 7);
    const espn = content?.data?.[0]?.espn_id;
    return espn ? String(espn) : null;
}

/**
 * nflverse game id -> ESPN event id for one season. The NFL game log keys on
 * `nfl.schedule.game_id` ("2024_01_LV_LAC"), but every GOP game page is an ESPN
 * id, so a game-log row can only link through the schedule's `espn` column.
 * One cached read per season, not one per row.
 */
export async function retrieveNflEspnGameIds(season: number): Promise<Record<string, string>> {
    // strict: a failed read must reject, so the player page is not cached without its game links
    const content = await requestPlayer('nfl', 'schedule', { season: String(season), select: 'game_id,espn', limit: '1000' }, 60 * 60 * 24);
    const out: Record<string, string> = {};
    for (const r of (content?.data ?? [])) {
        if (r?.game_id && r?.espn) out[String(r.game_id)] = String(r.espn);
    }
    return out;
}
