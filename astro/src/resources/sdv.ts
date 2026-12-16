import { getSecret } from "astro:env/server";
import { URLSearchParams } from "node:url";
import { ALL_TIME_MIN_SAMPLE, CFB_TEAM_METRIC_CATEGORIES, CURRENT_YEAR, MIN_PERCENTILE_WEEK, SDV_PLAYER_METRIC_CATEGORIES, SDV_RADAR_COLUMNS, SDV_TEAM_CARD_COLUMNS, SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_UNRANKED_COLUMNS, TEAM_SEASON_PCTILES } from "../utils/constants";
import type { ESPNGameHeader } from "./espn";
import { env } from "cloudflare:workers";
import { calculateNormCdf, cleanUpParams, safeCachePut } from "../utils/misc";
import { gopStorage, wrappedFetch } from "../utils/telemetry"
import { LEAGUES, type League, type SdvSource, leagueSource, teamCategoriesFor } from '../utils/league';
import { coachMetricColumns, type CoachRow } from '../utils/coaches';
import { formatRecord } from '../utils/resume';
import { type IngestStamps, purgeTarget } from '../utils/pagePurge';
import { PLAYER_SPLITS, isEspnAthleteId, playerBoardSort } from '../utils/players';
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

export interface SDVSeasonPercentile {
    season: number
    pctile: number
    GEI: number
    EPAplay: number
    pass_success: number
    rush_success: number
    early_down_success: number
    early_down_EPA: number
    late_down_success: number
    success: number
    yardsplay: number
    dropbacks: number
    rushes: number
    EPAdropback: number
    EPArush: number
    yardsdropback: number
    pass_explosive: number
    rush_explosive: number
    explosive: number
    third_down_success: number
    red_zone_success: number
    play_stuffed: number
    nonExplosiveEpaPerPlay: number
    havoc: number
    yardsrush: number
    lineyards: number
    opportunity_run: number
    third_down_distance: number
    /** cfbfastR-cfb-data #178 on; absent from older ladders and NFL's */
    run_stopped?: number | null
    power_success?: number | null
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

// the API base is per league: LEAGUES[league].sdvApiBase
const SDV_AUTH_TOKEN = getSecret("SDV_AUTH_TOKEN")

async function generateSDVCacheKey(fullKey: string): Promise<string> {
    const bufferText = new TextEncoder().encode(fullKey);
    const myDigest = await crypto.subtle.digest('SHA-256', bufferText);

    const hexString = [...new Uint8Array(myDigest)]
      .map(b => b.toString(16).padStart(2, '0'))
      .join('')
    return hexString;
}

// `GET /v1/meta` (sdv-db #85) answers when each table's data last changed:
// `datasets["cfb.team_summaries"] = "<ISO time>"`, stamped by the loader only
// after the new rows commit. That stamp goes into the table's cache key, so
// the first read after an ingest misses instead of serving pre-ingest numbers
// for the rest of a multi-day TTL; entries under an old stamp are never read
// again and expire on their own TTL. A table meta doesn't list (qa, most player
// routes; see PLAYER_ROUTE_TABLES) or a failed meta read keeps the unversioned key -- the behaviour
// before this. Meta is held in memory per isolate and shared through KV, both
// for SDV_META_TTL: one small Data API call per colo per 5 minutes, never one
// per request. A new ingest therefore shows within ~10 minutes (both windows).
const SDV_META_URL = new URL('meta', LEAGUES.cfb.sdvApiBase).toString();
const SDV_META_KEY = 'sdv-meta:datasets';
const SDV_META_TTL = 60 * 5;
// Single-flight: the in-flight read is shared, so a burst on a fresh isolate makes one
// meta call, not one per request. Sharing a promise across requests is safe under
// `handle_cross_request_promise_resolution` (default since compatibility_date
// 2024-10-14; ours is later). fetchSDVDatasets never rejects: a failure resolves to
// null, which holds for the window, then retries -- no per-request retry storm on a down API.
let sdvMeta: { at: number, datasets: Promise<Record<string, string> | null> } | undefined;
export const SDV_META_TIMEOUT_MS = 5_000;

/** The wait before the one retry of a read the Data API shed. An API process over its in-flight cap (or holding a request
 *  queued too long) refuses it at once with 503 + Retry-After: 1, before auth or the meter (sdv-db admission control, #358),
 *  so one retry a second later usually lands; without it the section renders empty (or a strict page fails) for that
 *  render. */
export const SDV_RETRY_503_MS = 1_000;
/** Up to this much more, at random, so the reads one overload shed do not all come back in the same instant. */
export const SDV_RETRY_JITTER_MS = 500;
/** The least of the caller's timeout the retry itself must still have after the wait (a read answers in ~0.1 s). */
export const SDV_RETRY_MIN_LEFT_MS = 500;

/** A Data API fetch, tried once more after SDV_RETRY_503_MS (plus jitter) when the API shed it: a 503 with Retry-After: 1
 *  (sdv-db admission control, admission.py RETRY_AFTER_S), whether it was refused at once (over the in-flight cap) or
 *  late (it queued up to SDV_API_MAX_QUEUE_MS, or a busy process ran the check late: owner 2026-12-15, ACC-2026-0122
 *  [86]). `deadline` (epoch ms) is the caller's timeout: no retry unless the wait plus SDV_RETRY_MIN_LEFT_MS still fits
 *  inside it (the first try's AbortSignal covers the retry too). Any other failure is returned as it is: a 503 with a
 *  longer Retry-After (a query or lock timeout, a full pool) already did its work; a 429 is the account's own limit;
 *  other 5xx are not shed load. */
async function fetchSDV(url: string, init: RequestInit, deadline = Infinity): Promise<Response> {
    const res = await wrappedFetch(url, init);
    if (res.status !== 503 || res.headers.get('retry-after') !== '1') return res;
    const wait = SDV_RETRY_503_MS + Math.floor(Math.random() * SDV_RETRY_JITTER_MS);
    if (Date.now() + wait + SDV_RETRY_MIN_LEFT_MS > deadline) return res;
    await res.body?.cancel().catch(() => {});  // best effort: an errored body must not skip the retry
    console.warn(`SDV API shed the read (503), retrying once in ${wait} ms: ${url}`)
    await new Promise((resolve) => setTimeout(resolve, wait));
    return wrappedFetch(url, init);
}

// `fresh` skips the shared KV copy (a pinned read's post-fetch check; see requestSDV).
async function fetchSDVDatasets(fresh = false): Promise<Record<string, string> | null> {
    try {
        const cached = fresh ? null : await env.SDV_API_CACHE.get(SDV_META_KEY, "json");
        if (cached) return cached as Record<string, string>;
        // every Data API read awaits this first (and the isolate memoises the promise), so a
        // stalled /v1/meta must give up rather than hold every read behind it
        const req = await fetchSDV(SDV_META_URL, { headers: { "Authorization": `Bearer ${SDV_AUTH_TOKEN}` }, signal: AbortSignal.timeout(SDV_META_TIMEOUT_MS) }, Date.now() + SDV_META_TIMEOUT_MS);
        if (!req.ok) throw new Error(`status ${req.status}`);
        const datasets = (await req.json() as any)?.datasets;
        if (!datasets || typeof datasets !== 'object') throw new Error('no datasets in the response');
        await safeCachePut(env.SDV_API_CACHE, SDV_META_KEY, JSON.stringify(datasets), SDV_META_TTL);
        return datasets;
    } catch (e) {
        console.warn(`SDV meta unavailable, cache keys stay unversioned: ${e}`);
        return null;
    }
}

/** When `<league>.<table>` last ingested, per /v1/meta; undefined when meta does not say.
 *  Exported for the "Last updated" stamps (utils/freshness.ts): the stamp a page shows is
 *  the one that keys its rows, so the rows are never older than the stamp. Never rejects.
 *  `fresh` asks /v1/meta itself, past the isolate's and KV's copies: the re-pin after a
 *  pinned read saw a newer ingest (TrendsRoute), which those copies may not show yet. */
export async function sdvIngestStamp(league: League, table: string, fresh = false): Promise<string | undefined> {
    return ingestStamp(LEAGUES[league].sdvSchema, table, fresh);
}

/** The page purge cron's next target across the football tables (utils/pagePurge.ts),
 *  from /v1/meta read past the cached copies. Only cfb and nfl: the purged tags are the
 *  football summary pages', and the basketball leagues' pages carry their own league tag
 *  and a 6 h TTL, so their ingests must not clear the football pages. */
export async function sdvPurgeTarget(purgedFor: IngestStamps, now: number): Promise<IngestStamps | undefined> {
    return purgeTarget(await fetchSDVDatasets(true), [LEAGUES.cfb.sdvSchema, LEAGUES.nfl.sdvSchema], purgedFor, now);
}

/** When `<schema>.<table>` last ingested, per /v1/meta; see sdvIngestStamp. */
async function ingestStamp(schema: string, table: string, fresh = false): Promise<string | undefined> {
    if (fresh) return (await fetchSDVDatasets(true))?.[`${schema}.${table}`];
    if (!sdvMeta || Date.now() - sdvMeta.at >= SDV_META_TTL * 1000) {
        sdvMeta = { at: Date.now(), datasets: fetchSDVDatasets() };
    }
    return (await sdvMeta.datasets)?.[`${schema}.${table}`];
}

/**
 * A Data API failure the caller must SEE rather than render around. Every
 * historical caller wants an empty table on a bad day; the player pages want
 * the opposite -- a real 404 has to become a 404 page, never an empty shell --
 * so they pass `strict` and branch on `status`.
 */
export class SDVRequestError extends Error {
    constructor(public status: number, public endpoint: string, message: string) {
        super(message);
        this.name = 'SDVRequestError';
    }
}

/**
 * One stamped render's pin (utils/freshness.ts): every read in the render is keyed by
 * `version`, the ingest stamp the page will show, and any read that cannot confirm its rows
 * belong to that stamp clears `held`, so the render drops its stamp (the rows still render).
 */
export interface SdvPin {
    version: string; held: boolean;
    /** The /v1/meta table `version` is the stamp of, when it is not the endpoint itself (a sub-route such as
     *  `team_summaries/percentiles` has no meta entry; it moves with `team_summaries`). */
    table?: string;
}
export const sdvPin = (version: string | undefined): SdvPin | undefined => version ? { version, held: true } : undefined;

/** The SDV_API_CACHE entry for a Data API 404: `{ [SDV_NOT_FOUND]: <the 404 body> }`. */
const SDV_NOT_FOUND = '__sdv_404';
/** How long a 404 is cached: a day under an ingest-stamped key (the next ingest changes the key, so a row that appears
 *  is seen at once); under the unversioned key the caller's TTL, from KV's 60 s minimum to an hour (an hour when the
 *  TTL depends on the content). /v1/meta has no entry for a player route, and a game page links a player before his
 *  rows are ingested, so a longer hold would keep a real player's page a 404 that long after his ingest; the routes in
 *  PLAYER_ROUTE_TABLES are keyed by the tables they read instead, so theirs get the day, unless sdv-db answered from its
 *  own 15-minute miss cache (X-SDV-Cache: hit), which can predate the ingest the key names and is of unknown age: that
 *  one is kept only KV's minute (`served`; rare, since GoP's own KV answers repeats). A ladder's empty cohort is kept
 *  half an hour (`cohort`). 30% of a week's Data API calls were 404s that repeat, missing player ids above all
 *  (ClaudeCowork data/2026-12-06-capacity-abuse/gop-api.md). */
const SDV_404_TTL = { stamped: 60 * 60 * 24, unversioned: 60 * 60, served: 60, cohort: 30 * 60, kvMin: 60 };
/** Only an id lookup's 404 is cached: sdv-db's player routes say "no cfb player with ESPN id 9" (or "no cfb rows / games
 *  / plays for ESPN id 9 ..."). Every other 404 is left alone, so a route or table GoP reads before sdv-db serves it
 *  (FastAPI's "Not Found", "unknown table cfb.x", "unknown schema"), a league-config 404, and a proxy's non-JSON page
 *  all work again as soon as sdv-db does. A ladder's empty cohort is cached half an hour (cohortEmpty). */
function rowMissing(body: string): boolean {
    return /\bESPN id \d+\b/.test(notFoundDetail(body) ?? '');
}
function notFoundDetail(body: string): string | undefined {
    try {
        const detail = JSON.parse(body)?.detail;
        return typeof detail === 'string' ? detail : undefined;
    } catch {
        return undefined;
    }
}
/** A percentile ladder's empty cohort ("no cfb player-games for {...}", "only 12 ... player-games for {...}", "no cfb
 *  split with >= 30 player-seasons for {...}"), cached half an hour. sdv-db already keeps an empty ladder up to an hour
 *  per process, so a cohort that fills shows at most half an hour later than uncached (the page falls back to the wider
 *  cohort meanwhile). Uncached, every player page asked again and sdv-db charged each one as a season scan (sdv-db
 *  docs/api-tiers.md): 22k CFB ladder 404s in 8 days to 2026-12-12. */
function cohortEmpty(endpoint: string, body: string): boolean {
    return /^players\/(?:games|splits)\/percentiles$/.test(endpoint)
        && /\bplayer-(?:games|seasons) for \{/.test(notFoundDetail(body) ?? '');
}
/** The /v1/meta tables a player route reads (sdv-db player_routes.py), for a route with no meta entry of its own:
 *  seasons the season tables, splits with a `season` the play-by-play (without one it also reads the per-game and
 *  season tables, so it is left unversioned), and for NFL also the ESPN-to-gsis crosswalk both resolve the id through
 *  (players, then rosters). A key stamped with all of them moves when any one ingests. The identity route, the game
 *  log and the ladders keep the unversioned key: they read more tables, 404 far less, or (the ladders) would recompute
 *  a season scan at every ingest. */
const PLAYER_ROUTE_TABLES: [RegExp, string[], ((q?: URLSearchParams) => boolean)?][] = [
    [/^players\/[^/]+\/seasons$/, ['passing', 'rushing', 'receiving']],
    [/^players\/[^/]+\/splits$/, ['pbp'], (q) => !!q?.get('season')],
];
const NFL_ID_TABLES = ['players', 'rosters'];
/** The ingest stamp a read is keyed by: its own table's, or every table a player route reads (undefined, so the key
 *  stays unversioned, when meta lacks any of them). */
export async function endpointStamp(schema: string, endpoint: string, query?: URLSearchParams): Promise<string | undefined> {
    const route = PLAYER_ROUTE_TABLES.find(([r, , applies]) => r.test(endpoint) && (applies?.(query) ?? true))?.[1];
    const tables = route && schema === LEAGUES.nfl.sdvSchema ? [...route, ...NFL_ID_TABLES] : route;
    if (!tables) return ingestStamp(schema, endpoint);
    const stamps = await Promise.all(tables.map((t) => ingestStamp(schema, t)));
    return stamps.every(Boolean) ? stamps.join('|') : undefined;
}

/**
 * A Plus render (middleware.ts sets the request's `payloadMemo`) is never served from Workers Caching, so each one would
 * re-read every table it shows from SDV_API_CACHE: one KV read per table per view, where a cached anonymous view costs
 * none. Its reads go through this per-isolate copy of what SDV_API_CACHE answered instead, under the same hashed,
 * ingest-stamped key. Data, never HTML, and never per viewer: the rows are the same for everyone, and the gate still
 * decides per request what renders. Held at most PAYLOAD_MEMO_MS and at most half the read's own TTL past the KV read
 * (a live 60 s read: 30 s), bounded in characters; each caller parses its own copy, so no render shares mutable rows.
 * Every other render reads KV exactly as before. Only KV hits are copied: a miss's live read is stored in KV as before.
 */
const PAYLOAD_MEMO_MS = 60_000;
// a few MB of a 128 MB isolate even at two bytes a character
export const PAYLOAD_MEMO_MAX_CHARS = 2_000_000;
const payloadMemo = new Map<string, { from: number; until: number; raw: string }>();
// entries at most, so many small bodies cannot outgrow the character cap's intent through keys and map overhead
export const PAYLOAD_MEMO_MAX_ENTRIES = 2_000;
let payloadMemoChars = 0;

function dropPayload(key: string): void {
    const hit = payloadMemo.get(key);
    if (!hit) return;
    payloadMemoChars -= hit.raw.length;
    payloadMemo.delete(key);
}

/** For tests: a fresh isolate's empty copy. */
export function clearPayloadMemo(): void {
    payloadMemo.clear();
    payloadMemoChars = 0;
}
/** For tests: what the copy holds now. */
export const payloadMemoStats = () => ({ entries: payloadMemo.size, chars: payloadMemoChars });

async function readSDVCache(cacheKey: string, cacheTTL: number | ((content: any) => number)): Promise<any> {
    if (gopStorage.getStore()?.payloadMemo !== true) return env.SDV_API_CACHE.get(cacheKey, "json");
    const now = Date.now();
    const hit = payloadMemo.get(cacheKey);
    if (hit && hit.until > now) return JSON.parse(hit.raw);
    dropPayload(cacheKey);
    const raw = await env.SDV_API_CACHE.get(cacheKey);
    if (raw === null) return null;
    const content = JSON.parse(raw);
    const ttlS = content?.[SDV_NOT_FOUND] !== undefined ? SDV_404_TTL.kvMin : typeof cacheTTL === 'function' ? cacheTTL(content) : cacheTTL;
    const hold = Math.min(PAYLOAD_MEMO_MS, ttlS * 500);
    // a read that started later already landed: keep it
    if (hold > 0 && raw.length <= PAYLOAD_MEMO_MAX_CHARS / 4 && (payloadMemo.get(cacheKey)?.from ?? -Infinity) <= now) {
        dropPayload(cacheKey);  // a parallel render may have copied it meanwhile
        payloadMemo.set(cacheKey, { from: now, until: now + hold, raw });
        payloadMemoChars += raw.length;
        // expired entries (an old ingest stamp's, say) and then the oldest (insertion order) until the copy fits again
        for (const [k, v] of payloadMemo) {
            if (v.until > now && payloadMemoChars <= PAYLOAD_MEMO_MAX_CHARS && payloadMemo.size <= PAYLOAD_MEMO_MAX_ENTRIES) break;  // insertion order: the rest are newer
            dropPayload(k);
        }
    }
    return content;
}

// `pin` replaces the meta lookup for a stamped render; without it, meta is asked here.
async function requestSDV(endpoint: string, query?: URLSearchParams, body?: URLSearchParams, cacheTTL: number | ((content: any) => number) = 60, cacheEnabled = true, source: SdvSource = leagueSource('cfb'), strict = false, timeoutMs?: number, pin?: SdvPin): Promise<any> {
    if (!SDV_AUTH_TOKEN) {
        throw Error("SDV_AUTH_TOKEN not set, can not fire request")
    }
    const SDV_HTTP_URL = source.apiBase;

    let endpointURL = `${endpoint}`
    if (query && (query?.size || 0) > 0) {
        endpointURL += `?${query.toString()}`
    }

    // cfb keeps its historical cache keys; other leagues are namespaced
    const unversioned = source.namespace ? `${source.namespace}/${endpointURL}` : endpointURL;
    const stamp = cacheEnabled ? (pin?.version ?? await endpointStamp(source.schema, endpoint, query)) : undefined;
    const cacheKey = await generateSDVCacheKey(stamp ? `${unversioned}#${stamp}` : unversioned);

    // check cache first
    if (cacheEnabled) { 
        const cachedContent = await readSDVCache(cacheKey, cacheTTL);
        if (cachedContent?.[SDV_NOT_FOUND] !== undefined) {
            // the answer a live 404 gives, from the cache
            console.info(`SDV API cached 404: ${endpointURL}`)
            if (pin) pin.held = false;
            if (strict) throw new SDVRequestError(404, endpointURL, String(cachedContent[SDV_NOT_FOUND]))
            return { "data": [] }
        }
        if (cachedContent) {
            console.info(`SDV API cache hit: ${endpointURL}`)
            return cachedContent;
        }
    }

    console.info(`SDV API cache miss: ${endpointURL}`)
    const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
    const config: RequestInit = {
        headers: {
            "Authorization": `Bearer ${SDV_AUTH_TOKEN}`
        },
        body,
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {})
    }
    try {
        console.info(`SDV API live request: ${SDV_HTTP_URL}/${endpointURL}`)
        const req = await fetchSDV(`${SDV_HTTP_URL}/${endpointURL}`, config, deadline);
        const contentRaw: string = await req.text();
        if (!req.ok) {
            // Not under a pin: its key is the render's stamp, which a 404 from a newer ingest can't vouch for.
            const cohort = cohortEmpty(endpoint, contentRaw);
            if (req.status === 404 && cacheEnabled && !pin && (rowMissing(contentRaw) || cohort)) {
                const ttl = cohort ? SDV_404_TTL.cohort
                    : req.headers.get('x-sdv-cache') === 'hit' ? SDV_404_TTL.served
                    : stamp ? SDV_404_TTL.stamped
                    : typeof cacheTTL === 'number' ? Math.min(SDV_404_TTL.unversioned, Math.max(SDV_404_TTL.kvMin, cacheTTL))
                    : SDV_404_TTL.unversioned;
                await safeCachePut(env.SDV_API_CACHE, cacheKey, JSON.stringify({ [SDV_NOT_FOUND]: contentRaw.slice(0, 300) }), ttl)
            }
            if (strict) throw new SDVRequestError(req.status, endpointURL, contentRaw)
            throw new Error(`Request returned with status ${req.statusText}, content: ${contentRaw}`)
        }
        const content = JSON.parse(contentRaw);
        // Every SDV table answers { data: [...] }; a 200 carrying anything else (an
        // `{ error }` body, say) is not worth serving for the TTL, so it is parsed
        // and checked before it can reach the cache. Was cached first, checked never.
        // The player identity route is the one read that answers a bare object, and
        // it always carries `espn_id` -- an `{ error }`/`{ detail }` body never does.
        const cacheable = cacheEnabled && (Array.isArray(content?.data) || content?.espn_id !== undefined);
        // The Data API takes no as-of version, so a pinned read that missed may have fetched
        // rows from an ingest newer than its stamp. It holds only if a fresh meta read still
        // shows that stamp; otherwise the rows serve this render, are never stored under the
        // stamp, and the render drops its stamp.
        if (pin && !(cacheable && (await fetchSDVDatasets(true))?.[`${source.schema}.${pin.table ?? endpoint}`] === pin.version)) {
            pin.held = false;
            console.warn(`SDV pinned read could not confirm its stamp, not cached: ${endpointURL}`)
        } else if (cacheable) {
            console.info(`SDV API cache update: ${endpointURL}`)
            await safeCachePut(env.SDV_API_CACHE, cacheKey, contentRaw, typeof cacheTTL === 'function' ? cacheTTL(content) : cacheTTL)
        } else if (cacheEnabled) {
            console.warn(`SDV API response without a data array, not cached: ${endpointURL}`)
        }
        return content;
    } catch (e: any) {
        console.error(`ERROR while loading data from SDV API endpoint (${endpointURL}): ${e}`)
        if (pin) pin.held = false;
        // a read timeout is a 504 the caller can branch on, like any other strict failure
        if (strict && (e?.name === 'TimeoutError' || e?.name === 'AbortError')) throw new SDVRequestError(504, endpointURL, `timed out after ${timeoutMs}ms`)
        if (strict) throw e
        return {
            "data": []
        }
    }
}

/**
 * Rows of one Data API table for a league: `{ data: [...] }` on a good day; on a bad one
 * `[]` by default (the historical callers' contract), or the error itself with `strict`
 * (the player-keyed pages, which must tell an outage from an empty table).
 */
export async function retrieveRowsFrom<T>(source: SdvSource, table: string, query: Record<string, string> | URLSearchParams, cacheTTL: number | ((content: any) => number), strict = false, timeoutMs?: number): Promise<T[]> {
    const content = await requestSDV(table, new URLSearchParams(query), undefined, cacheTTL, true, source, strict, timeoutMs);
    if (strict && !Array.isArray(content?.data)) throw new SDVRequestError(502, table, 'no data array in the response');
    return (Array.isArray(content?.data) ? content.data : []) as T[];
}
export async function retrieveRows<T>(league: League, table: string, query: Record<string, string>, cacheTTL: number, strict = false): Promise<T[]> {
    return retrieveRowsFrom<T>(leagueSource(league), table, query, cacheTTL, strict);
}

/**
 * A hand-written route's whole answer (`{ count, data, ... }`), where the rows alone would drop what the route adds beside
 * them (the game finder's totals and counts). Strict: a failed read, or a body without a `data` array, throws.
 */
export async function retrieveBodyFrom<T extends { data: unknown[] }>(source: SdvSource, endpoint: string, query: Record<string, string>, cacheTTL: number, timeoutMs?: number): Promise<T> {
    const content = await requestSDV(endpoint, new URLSearchParams(query), undefined, cacheTTL, true, source, true, timeoutMs);
    if (!Array.isArray(content?.data)) throw new SDVRequestError(502, endpoint, 'no data array in the response');
    return content as T;
}

export interface SDVQaRow {
    game_id: number | string
    season: number
    source: string
    processing_version: string
    n_errors: number
    n_warnings: number
    ok: boolean
    failed_rule_ids?: string[]
}

export interface SDVQaSeason { rows: SDVQaRow[], ok: boolean }

/** The season QA asset the release builds publish as `<family>_qa_{season}`.
 *
 *  That asset is V2 of the data-integrity plan and is not published yet, so
 *  this 404s today and `requestSDV` answers `{data: []}`. The `ok` flag is what
 *  keeps those two apart: an empty answer from a service that replied means
 *  "not published yet", and a service that did not reply means nothing at all.
 *  /admin#qa says which, because rendering a failed query as an unpublished
 *  season is the same false claim as rendering it as a clean one. */
export async function retrieveQaSeason(season: number, league: League = 'cfb'): Promise<SDVQaSeason> {
    if (!LEAGUES[league].sdvEnabled) return { rows: [], ok: true };
    try {
        const content = await requestSDV('qa', new URLSearchParams({ season: String(season) }),
            undefined, 60 * 60, true, leagueSource(league));
        // requestSDV swallows its own errors into `{data: []}`, so an absent
        // array is the only signal left that the request did not come back
        return Array.isArray(content?.data) ? { rows: content.data, ok: true } : { rows: [], ok: false };
    } catch {
        return { rows: [], ok: false };
    }
}

/**
 * The season whose percentile ladder a game is ranked against: its own, except
 * early in a season that is still being played. That season's ladder is built
 * from the games played so far, so before week `MIN_PERCENTILE_WEEK` it rests on
 * a few weeks of games and its tails move week to week; those games (and
 * preseason ones) rank against the previous season's full ladder, and the box
 * caption names that season. A finished season is always its own: its ladder
 * is complete, and the eras differ (havoc's pass-breakup coverage, EPA levels).
 *
 * The rule goes by week because the ladder carries no sample size: the
 * endpoint answers 99 rows, one per `pctile`, and nothing about how many
 * team-games built them. A count from the data side would make it exact.
 * "Still being played" is ESPN's `season.current`; a header without it falls
 * back to `CURRENT_YEAR`.
 */
export function percentileSeason(header: Pick<ESPNGameHeader, 'season' | 'week'>): number {
    const { year, type, current } = header.season;
    if (!(current ?? year >= CURRENT_YEAR)) return year;
    const early = type == 1 || (type == 2 && header.week < MIN_PERCENTILE_WEEK);
    return early ? year - 1 : year;
}

export async function retrievePercentiles(season?: number, percentile?: number, maxLookback = SDV_MAX_LOOKBACK_YEAR, league: League = 'cfb', pin?: SdvPin): Promise<SDVSeasonPercentile[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    if (!season && !percentile) {
        console.error(`failed to retreive percentiles, must provide 'season' AND/OR 'pctile'`)
        return [];
    }
    const payload: Record<string, any> = {};
    if (season) {
        payload["season"] = String(season)
    }
    if (percentile) {
        payload["pctile"] = percentile
    }
    let rows: SDVSeasonPercentile[];
    try {
        // strict: a service that did not answer throws here, so it is not mistaken
        // for a season without a ladder (an earlier season would not answer either)
        const content = await requestSDV("percentiles", new URLSearchParams(payload), undefined, 60 * 60 * 24 * 7, true, leagueSource(league), true, undefined, pin);
        rows = Array.isArray(content?.data) ? content.data : [];
    } catch (err) {
        console.error(`could not load percentiles (${percentile}) for ${league} in ${season}: ${err}`);
        return [];
    }
    if (rows.length > 0 || !season || (season - 1) < maxLookback) {
        return rows;
    }
    // no ladder published for this season yet (a new season before its first
    // build): rank against the nearest earlier season that has one
    console.warn(`no percentiles for ${league} in ${season}, checking ${season - 1}`);
    return await retrievePercentiles(season - 1, percentile, maxLookback, league, pin);
}

/** The team-SEASON distribution of one metric in one season ('team-season-bands'): `values` are its
 *  TEAM_SEASON_PCTILES quantiles over every team's season. `metric` is the team_summaries column name, so it needs
 *  no key translation. One row per (season, metric) rather than one per point keeps the island's props under
 *  today's team-game ladder (~600 rows for cfb instead of ~3,000). */
export interface SDVTeamSeasonBand {
    season: number
    metric: string
    values: number[]
}

// the trend chart's dropdown metrics -- the 26 the route serves
const TEAM_SEASON_METRICS = new Set(['differential', 'offensive', 'defensive'].flatMap(c => Object.keys(SDV_TEAM_METRIC_CATEGORIES[c])));

/** The route's rows -> their five ladder points, dropping any row whose shape is off (a metric the chart does not
 *  know, or breaks that are not 101 finite, non-decreasing numbers). */
export function teamSeasonBands(rows: unknown): SDVTeamSeasonBand[] {
    if (!Array.isArray(rows)) return [];
    const out: SDVTeamSeasonBand[] = [];
    let dropped = 0;
    for (const row of rows) {
        const breaks = row?.breaks;
        const ok = Number.isInteger(row?.season) && TEAM_SEASON_METRICS.has(row?.metric) && Array.isArray(breaks) && breaks.length === 101
            && breaks.every((b: unknown, i: number) => typeof b === 'number' && Number.isFinite(b) && (i === 0 || b >= breaks[i - 1]));
        if (!ok) { dropped++; continue; }
        // 4 decimals is far below a pixel on any of these axes, and halves the bytes
        out.push({ season: row.season, metric: row.metric, values: TEAM_SEASON_PCTILES.map(p => Math.round(breaks[Math.round(p * 100)] * 1e4) / 1e4) });
    }
    if (dropped) console.warn(`team season percentiles: dropped ${dropped} malformed row(s)`);
    return out;
}

/**
 * The team-season distribution of every trend-chart metric, every season (sdv-db `team_summaries/percentiles`),
 * flattened to the five ladder points so only those reach the client. One read per league (~1.2 MB cfb), keyed by
 * team_summaries' ingest stamp so it moves when that table re-ingests. A 404 (no season with enough teams), a
 * failed read or a throw (no token, KV down) is no bands: `[]`.
 */
export async function retrieveTeamSeasonPercentiles(league: League = 'cfb', pin?: SdvPin): Promise<SDVTeamSeasonBand[]> {
    if (!LEAGUES[league].sdvEnabled) return [];
    try {
        // a caller showing the stamp passes its own pin (National Trends); `table`: the sub-route moves with team_summaries
        if (!pin) pin = sdvPin(await sdvIngestStamp(league, 'team_summaries'));
        if (pin) pin.table = 'team_summaries';
        // requestSDV throws before its own catch on a missing token or a failed KV read: no bands, like the ladder reads
        const content = await requestSDV('team_summaries/percentiles', undefined, undefined, 60 * 60 * 24 * 7, true, leagueSource(league), false, undefined, pin);
        return teamSeasonBands(content?.data);
    } catch (err) {
        console.error(`could not load team season percentiles for ${league}: ${err}`);
        return [];
    }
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
    const content = await requestSDV('league_averages', new URLSearchParams(query), undefined, 60 * 60 * 24, true, leagueSource(league));
    return content?.data ?? [];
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
    pin?: SdvPin // a stamped render's pin; see requestSDV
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
        const content: SDVAPIResponse<SDVTeamSummary> = await requestSDV(endpoint, new URLSearchParams(payload), undefined, 60 * 60 * 24 * 3, true, leagueSource(league), false, timeoutMs, pin);
        // a 200 without a data array reads as a failed read ([]), never as undefined rows every caller would filter
        if (!Array.isArray(content?.data)) {
            console.error(`team summaries ${league} ${season}: the response carried no data array`);
            return [];
        }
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
    const read = (endpoint: string, select: string, p?: SdvPin) =>
        requestSDV(endpoint, new URLSearchParams({ season: String(season), select, limit: '100' }), undefined, 60 * 60 * 24 * 3, true, leagueSource('nfl'), true, TEAM_BOARD_TIMEOUT_MS, p)
            .then((c: SDVAPIResponse<Record<string, any>>) => {
                if (!c?.data?.length) throw new Error(`nfl ${endpoint} ${season} returned no rows`);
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
        requestSDV('ratings', new URLSearchParams({ season: String(season), select, limit: '150' }), undefined, 60 * 60 * 24 * 3, true, leagueSource('cfb'), false, TEAM_BOARD_TIMEOUT_MS)
            .then((c: SDVAPIResponse<Record<string, unknown>>) => c?.data ?? [])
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
    const content: SDVAPIResponse<Record<string, any>> = await requestSDV('defense_vs_position', query, undefined, 60 * 60 * 24 * 3, true, leagueSource(league), false, TEAM_BOARD_TIMEOUT_MS, pin);
    return pivotDefenseVsPosition(content?.data ?? []);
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
        const content: SDVAPIResponse<SDVTeamSummary> = await requestSDV('team_summaries', new URLSearchParams({ season: String(season), select, limit: '150' }), undefined, 60 * 60 * 24 * 3, true, leagueSource(league), false, TEAM_BOARD_TIMEOUT_MS, pin);
        const rows = content?.data ?? [];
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
    const read = (table: string, select: string[], limit: string, p?: SdvPin) => requestSDV(table, new URLSearchParams({ season: String(season), select: select.join(','), limit }),
        undefined, 60 * 60 * 24 * 3, true, leagueSource('cfb'), false, CFB_FOURTH_DOWNS_TIMEOUT_MS, p)
        .then((c: SDVAPIResponse<Record<string, any>>) => c?.data ?? [])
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
        let content: SDVAPIResponse<SDVPlayerSummary>;
        if (Object.values(SummaryType).includes(category)) {
            content = await requestSDV(category, new URLSearchParams(payload), undefined, 60 * 60 * 24 * 3, true, leagueSource(league), false, undefined, pin);
        } else {
            throw Error(`Category '${category}' not implemented`)
        }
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
        const content: SDVAPIResponse<{ team_id: number; conference: string; division?: string }> = await requestSDV('team_summaries', query, undefined, 60 * 60 * 24 * 3, true, leagueSource(league));
        const rows = content?.data ?? [];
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
        const content = await requestSDV('team_summaries', query, undefined, ttl, true, leagueSource('cfb'), true, ALL_TIME_TIMEOUT_MS, pin);
        const rows: LadderTeamRow[] | null = Array.isArray(content?.data) && content.data.length > 0 ? content.data : null;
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
        const content: SDVAPIResponse<{ team_id: number; color: string | null; alt_color: string | null }> = await requestSDV('team_info', query, undefined, 60 * 60 * 24 * 7, true, leagueSource(league));
        return Object.fromEntries((content?.data ?? []).map((t) => [String(t.team_id), { color: t.color, alt_color: t.alt_color }]));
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
        const content = await requestSDV(category, allTimePlayerQuery(category, metric, league), undefined, 60 * 60 * 24 * 3, true, leagueSource(league), true, ALL_TIME_TIMEOUT_MS, pin);
        return Array.isArray(content?.data) ? content.data : null;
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
    const content = await requestSDV(table, query, undefined, 60 * 60 * 24, true, leagueSource(league), true);
    // Strict means every ranked row or an error. A 200 whose body has no `data`
    // array, or a page the API cut short (`next` set), would otherwise pass for a
    // short list and drop the players ranked past the cut.
    if (!Array.isArray(content?.data)) throw new Error(`ranked rows: no data array in the ${league}/${table} response`);
    if (content.next) throw new Error(`ranked rows: ${league}/${table} ${season} has more than ${RANKED_ROWS_LIMIT} ranked rows`);
    return content.data;
}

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

/** One season of cfb.ratings, the totals model's inputs; null when the read fails or comes back cut short (the page
 *  then says the score is unavailable and is not cached), [] when the season has no rows. */
export async function retrieveCfbRatings(season: number): Promise<SDVCfbRating[] | null> {
    try {
        const content = await requestSDV('ratings', new URLSearchParams({ season: String(season), select: 'team_id,adj_off_epa,adj_def_epa,games,off_pace', limit: '150' }), undefined, 60 * 60 * 24 * 3, true, leagueSource('cfb'), true);
        // a partial season would skew the league-average pace, so it counts as no read
        return Array.isArray(content?.data) && !content.next ? content.data : null;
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
        const content = await requestSDV('team_talent', new URLSearchParams({ season: String(season), select: 'team_id,talent_composite,blue_chip_ratio', limit: String(TEAM_TALENT_LIMIT) }), undefined, 60 * 60 * 24, true, leagueSource('cfb'), true, TEAM_TALENT_TIMEOUT_MS);
        if (!Array.isArray(content?.data) || content.next || content.data.length >= TEAM_TALENT_LIMIT) return null;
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
        const content = await requestSDV(table, new URLSearchParams({ season: String(season), team_id: String(team_id), select, limit: String(PREGAME_MODELS_LIMIT) }), undefined, 60 * 60 * 24, true, leagueSource('cfb'), true, PREGAME_MODELS_TIMEOUT_MS);
        if (!Array.isArray(content?.data) || content.next || content.data.length >= PREGAME_MODELS_LIMIT) throw new Error(`no whole team-season in the answer (${content?.data?.length} rows)`);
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
    const content: SDVAPIResponse<SDVTeam> = await requestSDV("team_info", new URLSearchParams({ team_id: String(teamId), limit: "1" }), undefined, 60 * 60 * 24 * 7, true, leagueSource(league));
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
    const content: SDVAPIResponse<SDVGame>  = await requestSDV(LEAGUES[league].scheduleTable, params, undefined, 60 * 60 * 24, true, leagueSource(league));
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
        const content = await requestSDV('team_opponent_splits', new URLSearchParams({ season: String(season), [key]: String(teamId) }), undefined, 60 * 60 * 24 * 3, true, leagueSource(league), true);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for ${key}=${teamId}`);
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
        const content = await requestSDV('adv_player_usage', query, undefined, 60 * 60 * 24 * 3, true, leagueSource(league), true, SEASON_SPLITS_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for pos_team_id=${teamId}`);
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
            requestSDV('usage_players', query, undefined, 60 * 60 * 24 * 3, true, leagueSource(league), true, undefined, pin),
            // under the rows' pin, so a new usage_players ingest re-reads the school map with it
            college ? requestSDV('team_summaries', new URLSearchParams({ season: String(season), select: 'team_id,pos_team', limit: '400' }), undefined, 60 * 60 * 24 * 3, true, leagueSource(league), true, undefined, pin) : null,
        ]);
        if (!Array.isArray(content?.data)) throw new Error('no data array');
        if (!fbs) return content.data.slice(0, limit);
        if (!Array.isArray(fbs.data) || fbs.data.length === 0) throw new Error('no FBS team list');
        const schools = new Map<string, string | null>(fbs.data.map((t: any) => [String(t.team_id), t.pos_team ?? null]));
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
        const content = await requestSDV('team_adjustment_ledger', query, undefined, 60 * 60 * 24, true, leagueSource(league), true, TEAM_LEDGER_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for team_id=${teamId}`);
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
        const content = await requestSDV('adjusted_breakdowns', query, undefined, 60 * 60 * 24, true, leagueSource(league), true, TEAM_BREAKDOWNS_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for team_id=${teamId}`);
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
        const content = await requestSDV('special_teams_phase', query, undefined, 60 * 60 * 24, true, leagueSource(league), true, TEAM_SPECIAL_TEAMS_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for team_id=${teamId}`);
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
        const content = await requestSDV('ratings_weekly', query, undefined, 60 * 60 * 24, true, leagueSource(league), true, TEAM_RATINGS_WEEKLY_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for team_id=${team}`);
        return nfl ? nflRatingWeeks(content.data) : content.data;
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
    const content = await requestSDV(league === 'nfl' ? 'espn_pbp' : 'pbp', query, undefined, 60 * 60 * 24, true, leagueSource(league), true, TEAM_PASS_PLAYS_TIMEOUT_MS);
    if (!Array.isArray(content?.data)) throw new Error(`no data array for ${key}=${id}`);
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
        const content = await requestSDV(league === 'nfl' ? 'espn_pbp' : 'pbp', query, undefined, 60 * 60 * 24, true, leagueSource(league), true, TEAM_FOURTH_DOWNS_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error(`no data array for team_id=${teamId}`);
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
        const content = await requestSDV('team_opponent_splits', query, undefined, 60 * 60 * 24 * 3, true, leagueSource(league), true, SEASON_SPLITS_TIMEOUT_MS);
        if (!Array.isArray(content?.data)) throw new Error('no data array');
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
        const content: SDVAPIResponse<T> = await requestSDV(table, new URLSearchParams(payload), undefined, COACH_TENDENCIES_TTL, true, leagueSource(league), strict, timeoutMs);
        if (strict && !Array.isArray(content?.data)) throw new SDVRequestError(502, table, 'no data array in the response');
        const rows = Array.isArray(content?.data) ? content.data : [];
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
// `requestSDV(..., strict)` and return `null` for a 404 while letting any other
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

/** A 404 is "no such player"; anything else (a timeout included) is a real failure and is rethrown. */
async function requestPlayer(league: League, path: string, query: Record<string, string>, ttl: number): Promise<any | null> {
    try {
        return await requestSDV(path, new URLSearchParams(query), undefined, ttl, true, leagueSource(league), true, PLAYER_READ_TIMEOUT_MS);
    } catch (e) {
        if (e instanceof SDVRequestError && e.status === 404) return null;
        throw e;
    }
}

export async function retrievePlayer(espnId: string, league: League = 'cfb'): Promise<SDVPlayer | null> {
    const content = await requestPlayer(league, `players/${espnId}`, {}, 60 * 60 * 24);
    return content?.espn_id ? content as SDVPlayer : null;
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
    const content = await requestPlayer(league, `players/${espnId}/splits`, { season: String(season) }, 60 * 60 * 6);
    return content?.data ?? [];
}

/**
 * TFD-13 ('player-profile-tiles'): his season rows of sdv-py's `usage_players` (one per team he played for), the
 * target and share-of-team half of the player page's profile. Both leagues key the table on the ESPN athlete id.
 * Throws on a failed read, so the page is degraded and not cached; none is `[]`.
 */
export async function retrievePlayerUsage(espnId: string, season: number, league: League = 'cfb'): Promise<UsageRow[]> {
    const content = await requestPlayer(league, 'usage_players', { season: String(season), player_id: String(espnId) }, 60 * 60 * 6);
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

// --------------------------------------------------------------- sitemap reads
//
// The player sitemaps need every player id each season has, which the Data API has
// no player-list route for -- but the season leaderboard tables are exactly that:
// one row per player-team-season in passing/rushing/receiving, the same tables
// `/players/{id}` builds `seasons` from (sdv-db `player_routes._seasons`), so
// every id read here is a player whose `?season=` page renders.
//
// Workers on the free plan may make 50 external subrequests per request, and which
// plan this Worker runs on is not recorded anywhere in the repo. So a league's ids
// are read in a handful of whole-table reads -- every season at once, one SQL
// statement each, no offset paging -- and the reader refuses to go past a fixed
// budget rather than let the platform kill the request part way. A season file
// asks for its one season only: ~4k CFB rows to parse instead of the league's ~90k.

/** The Data API's `MAX_LIMIT` (sdv-db `api/query.py`): a larger `limit` is capped to it. */
const SITEMAP_ROW_LIMIT = 50_000;
/** Data API reads one league's ids may take. A request's other subrequests are the
 *  /v1/meta read and the middleware's telemetry POST (`waitUntil`, same request), so
 *  two leagues at the budget make 2 + 2 x 23 = 48, under the free plan's 50.
 *  Today CFB takes 3 and NFL 4 (3 tables + the crosswalk); at 4x today's rows, CFB takes 15. */
export const SITEMAP_FETCH_BUDGET = 23;
/** Subrequests every sitemap request makes besides the reader's: meta + the telemetry POST. */
export const SITEMAP_OTHER_SUBREQUESTS = 2;
/** A stalled Data API read becomes an error (and an uncached 503), never a hung request. */
const SITEMAP_READ_TIMEOUT_MS = 15_000;
const SITEMAP_SEASON_TABLES = ['passing', 'rushing', 'receiving'] as const;

type SitemapRow = { player_id: string | number | null; season: number };

/**
 * Every row a season table has for seasons `from`..`to`, as one read when it fits under
 * the row limit. A full answer may be truncated, so the range is halved and each half
 * read instead; a single season that alone fills the limit throws. Each read is one
 * statement, so it sees one snapshot: an ingest between two reads can only touch
 * different seasons, never shift rows between pages the way offset paging would.
 */
async function readSeasonRange(league: League, table: string, from: number, to: number, budget: { left: number }): Promise<SitemapRow[]> {
    if (--budget.left < 0) throw new Error(`player sitemap: ${league} ids need more than ${SITEMAP_FETCH_BUDGET} Data API reads`);
    const rows = await retrieveRowsFrom<SitemapRow>(leagueSource(league), table, {
        select: 'player_id,season', season__gte: String(from), season__lte: String(to), limit: String(SITEMAP_ROW_LIMIT),
    }, 60 * 60 * 24, true, SITEMAP_READ_TIMEOUT_MS);
    if (rows.length < SITEMAP_ROW_LIMIT) return rows;
    if (from === to) throw new Error(`player sitemap: ${league}.${table} ${from} fills the ${SITEMAP_ROW_LIMIT}-row limit`);
    const mid = Math.floor((from + to) / 2);
    return [...await readSeasonRange(league, table, from, mid, budget), ...await readSeasonRange(league, table, mid + 1, to, budget)];
}

async function readPlayerSitemapIds(league: League, only?: number): Promise<Map<number, string[]>> {
    if (!LEAGUES[league].sdvEnabled) return new Map();
    const seasons = only === undefined ? LEAGUES[league].seasons : [only];
    const budget = { left: SITEMAP_FETCH_BUDGET };
    let espnByGsis: Map<string, string> | null = null;
    if (league === 'nfl') {
        // NFL rows key on gsis; nfl.players is one row per player (~25k), one read
        budget.left--;
        const xwalk = await retrieveRowsFrom<{ gsis_id: string | null; espn_id: string | number | null }>(leagueSource('nfl'), 'players',
            { select: 'gsis_id,espn_id', limit: String(SITEMAP_ROW_LIMIT) }, 60 * 60 * 24 * 7, true, SITEMAP_READ_TIMEOUT_MS);
        if (xwalk.length >= SITEMAP_ROW_LIMIT) throw new Error(`player sitemap: nfl.players fills the ${SITEMAP_ROW_LIMIT}-row limit`);
        espnByGsis = new Map(xwalk.filter((r) => r.gsis_id && r.espn_id != null).map((r) => [String(r.gsis_id), String(r.espn_id)]));
    }
    const tables = await Promise.all(SITEMAP_SEASON_TABLES.map((t) =>
        readSeasonRange(league, t, Math.min(...seasons), Math.max(...seasons), budget)));
    const bySeason = new Map<number, Set<string>>();
    for (const r of tables.flat()) {
        if (r.player_id === null || r.player_id === undefined || !seasons.includes(Number(r.season))) continue;
        const id = espnByGsis ? espnByGsis.get(String(r.player_id)) : String(r.player_id);
        if (!id || !isEspnAthleteId(id)) continue;
        const season = Number(r.season);
        if (!bySeason.has(season)) bySeason.set(season, new Set());
        bySeason.get(season)!.add(id);
    }
    return new Map([...bySeason].sort(([a], [b]) => a - b)
        .map(([s, ids]) => [s, [...ids].sort((a, b) => Number(a) - Number(b))] as [number, string[]]));
}

// One read per league per isolate at a time: concurrent crawler hits on a cold
// index and its files share it (safe across requests; see `sdvMeta` above).
const sitemapIdsInFlight = new Map<string, Promise<Map<number, string[]>>>();

/**
 * The ESPN athlete ids with a passing, rushing or receiving season row, per season
 * (seasons with none are left out): ids as strings, unique, ascending. A player whose
 * page rests on per-game rows alone (a defense-only player: the Data API has no
 * defensive season tables) is deliberately not listed -- his page has no season line
 * or splits; see PR #358 open question 2. Every season of the league, or with
 * `season` just that one (a season file's read: `season__gte = season__lte`). CFB's season tables key on the ESPN id
 * itself; NFL's key on gsis and map through the nflverse crosswalk (`nfl.players`),
 * and a player it has no ESPN id for is left out -- his gsis URL would only redirect.
 * Strict: a failed, stalled or over-budget read throws.
 */
export function retrievePlayerSitemapIds(league: League, season?: number): Promise<Map<number, string[]>> {
    const key = `${league}:${season ?? 'all'}`;
    let p = sitemapIdsInFlight.get(key);
    if (!p) {
        p = readPlayerSitemapIds(league, season).finally(() => sitemapIdsInFlight.delete(key));
        sitemapIdsInFlight.set(key, p);
    }
    return p;
}
