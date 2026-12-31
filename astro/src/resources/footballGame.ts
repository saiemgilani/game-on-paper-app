// Football processor wire types. Optional enrichment fields vary by feed and season.
// Runtime validation stays at the decoder in footballResponse.ts.
import type { DriveSummary } from '../utils/driveSummary';
import type { GameStory } from '../utils/gameStory';
import type { ESPNGameClock, ESPNGameHeader, ESPNGeoBroadcast, ESPNPlayTeam, ESPNPlayTeamParticipant, ESPNPlayType, ESPNSeason, ESPNTeam, ESPNWinProbability } from "./espn"
import type { ProcessedBoxScore } from './footballBox';

interface ProcessedModelInput {
    down: number
    distance: number
    yardsToEndzone: number
    TimeSecRem: number
    adj_TimeSecRem: number
    pos_score_diff: number
    posTeamTimeouts: number
    defTeamTimeouts: number
    ExpScoreDiff: number
    ExpScoreDiff_Time_Ratio: number
    spread_time: number
    pos_team_receives_2H_kickoff: number
    is_home: number
    period: number
}

interface ProcessedAdvancedMetric {
    before: number
    after: number
    added: number
}

/** Null on an overtime two-point try whose score ESPN got wrong (`after` can still be there on the game's last play). */
interface ProcessedWinProbability {
    before: number | null
    after: number | null
    added: number | null
}

interface ProcessedPlayState {
    team: { id: number, name?: string }
    pos_team: { id: number, name: string }
    def_pos_team: { id: number, name: string }
    down: number
    distance: number
    yardLine: number
    yardsToEndzone: number
    homeScore: number
    awayScore: number
    pos_team_score: number
    def_pos_team_score: number
    pos_score_diff: number
    posTeamTimeouts: number
    defPosTeamTimeouts: number
    ExpScoreDiff: number
    ExpScoreDiff_Time_Ratio: number
    shortDownDistanceText: string
    possessionText: string
    downDistanceText: string
    posTeamSpread?: number
}

interface ProcessedModelInputs {
    start: ProcessedModelInput
    end: ProcessedModelInput
}

export interface ProcessedPlay {
  A_score_diff?: number
  EPA: number
  EPA_explosive: boolean
  EPA_explosive_pass: boolean
  EPA_explosive_rush: boolean
  EPA_fg?: number
  EPA_kickoff?: number
  EPA_middle_8_success: boolean
  EPA_middle_8_success_pass: boolean
  EPA_middle_8_success_rush: boolean
  EPA_non_explosive?: number
  EPA_pass?: number
  EPA_penalty?: number
  EPA_punt?: number
  EPA_rush?: number
  EPA_scrimmage?: number
  EPA_sp: number
  EPA_success: boolean
  EPA_success_EPA?: number
  EPA_success_early_down: boolean
  EPA_success_early_down_pass: boolean
  EPA_success_early_down_rush: boolean
  EPA_success_late_down: boolean
  EPA_success_late_down_pass: boolean
  EPA_success_late_down_rush: boolean
  EPA_success_pass: boolean
  EPA_success_pass_EPA?: number
  EPA_success_passing_down: boolean
  EPA_success_passing_down_EPA?: number
  EPA_success_rush: boolean
  EPA_success_rush_EPA?: number
  EPA_success_standard_down: boolean
  EPA_success_standard_down_EPA?: number
  EP_between?: number
  EP_end: number
  EP_start: number
  EP_start_touchback: number
  HA_score_diff: number
  H_score_diff?: number
  TFL: boolean
  TFL_pass: boolean
  TFL_rush: boolean
  action_play: boolean
  adj_rush_yardage?: unknown
  athlete_name?: string
  awayScore: number
  awayTeamAbbrev: string
  awayTeamId: number
  awayTeamMascot: string
  awayTeamName: string
  awayTeamNameAlt: string
  awayTimeoutCalled: boolean
  away_wp_after: number
  away_wp_after_naive: number
  away_wp_before: number
  away_wp_before_naive: number
  change_of_pos_team: boolean
  change_of_poss: boolean
  clock: ESPNGameClock
  "clock.minutes": number
  "clock.seconds": number
  completion: boolean
  cp?: number
  cpoe?: number
  def_EPA: number
  def_fumble_lost: boolean
  def_pos_team: number
  def_pos_team_score: number
  def_pos_unit: string
  def_wp_after: number
  def_wp_after_naive: number
  def_wp_before: number
  def_wp_before_naive: number
  defense_score_play: boolean
  distance: number
  down: number
  down_1: boolean
  down_1_end: boolean
  down_2: boolean
  down_2_end: boolean
  down_3: boolean
  down_3_end: boolean
  down_4: boolean
  down_4_end: boolean
  downs_turnover: boolean
  "drive.description": string
  "drive.displayResult": string
  "drive.end.clock.displayValue"?: string
  "drive.end.period.number": number
  "drive.end.period.type": string
  "drive.end.yardLine": number
  "drive.id": string
  "drive.isScore": boolean
  "drive.offensivePlays": number
  "drive.result": string
  "drive.shortDisplayResult": string
  "drive.start.clock.displayValue": string
  "drive.start.period.number": number
  "drive.start.period.type": string
  "drive.start.text": string
  "drive.start.yardLine": number
  "drive.team.abbreviation": string
  "drive.team.displayName": string
  "drive.team.name": string
  "drive.team.shortDisplayName": string
  "drive.timeElapsed.displayValue": string
  "drive.yards": number
  drive_offense_plays: number
  drive_offense_yards: number
  drive_play_index: number
  drive_start: number
  drive_stopped: boolean
  drive_total_yards: number
  early_down: boolean
  early_down_pass: boolean
  early_down_rush: boolean
  end: ProcessedPlayState
  "end.ExpScoreDiff": number
  "end.ExpScoreDiff_Time_Ratio": number
  "end.TimeSecsRem": number
  "end.adj_TimeSecsRem": number
  "end.awayScore": number
  "end.awayTeamTimeouts": number
  "end.defPosTeamTimeouts": number
  "end.def_pos_team.id": number
  "end.def_pos_team.name": string
  "end.def_pos_team_score": number
  "end.elapsed_share": number
  "end.homeScore": number
  "end.homeTeamTimeouts": number
  "end.is_home": boolean
  "end.pos_score_diff": number
  "end.pos_team.id": number
  "end.pos_team.name": string
  "end.pos_team_receives_2H_kickoff": boolean
  "end.pos_team_score": number
  "end.pos_team_spread": number
  "end.spread_time": number
  "end.yard": number
  end_of_half?: boolean
  era: number
  expectedPoints: ProcessedAdvancedMetric
  extra_point_result?: string
  fg_attempt: boolean
  fg_block_player_id?: number | string | null
  fg_block_player_name?: string | null
  fg_kicker_player_id?: number
  fg_kicker_player_name?: string
  fg_made: boolean
  fg_make_prob?: number
  fg_return_player_id?: number | string | null
  fg_return_player_name?: string | null
  fg_team?: number
  fg_wp?: number
  fg_wp_diff?: number
  field_goal_result?: string
  firstHalfKickoffTeamId: number
  first_down_created: boolean
  first_down_prob?: number
  forced_fumble: boolean
  forced_fumble_team: number
  fourth_down_recommendation?: string
  fumble_forced_player_id?: number
  fumble_forced_player_name?: string
  fumble_lost: boolean
  fumble_or_muff: boolean
  fumble_player_id?: number | string | null
  fumble_player_name?: string | null
  fumble_recovered: boolean
  fumble_recovered_player_id?: number | string | null
  fumble_recovered_player_name?: string
  fumble_recovery_team?: number
  fumble_vec: boolean
  fumbling_team?: number
  gameSpread: number
  gameSpreadAvailable: boolean
  game_id: number
  game_play_number: number
  go_boost?: number
  go_wp?: number
  go_wp_diff?: number
  goal_to_go: boolean
  half: number
  havoc: boolean
  highlight_run: boolean
  highlight_yards?: number
  homeFavorite: boolean
  homeScore: number
  homeTeamAbbrev: string
  homeTeamId: number
  homeTeamMascot: string
  homeTeamName: string
  homeTeamNameAlt: string
  homeTeamSpread: number
  homeTimeoutCalled: boolean
  home_wp_after: number
  home_wp_after_naive: number
  home_wp_before: number
  home_wp_before_naive: number
  id: number
  int: boolean
  int_td: boolean
  int_turnover: boolean
  interception_player_id?: number | string | null
  interception_player_name?: string | null
  interception_team: number
  isPenalty: boolean
  isTurnover: boolean
  is_blocked_fg_turnover: boolean
  is_blocked_punt_turnover: boolean
  is_def_pos_team_turnover: boolean
  is_home: boolean
  is_pos_team_turnover: boolean
  is_st_turnover: boolean
  is_turnover: boolean
  kick_play: boolean
  kick_return_team?: number
  kicking_team?: number
  kickoff_downed: boolean
  kickoff_fair_catch: boolean
  kickoff_onside: boolean
  kickoff_oob: boolean
  kickoff_play: boolean
  kickoff_player_id?: number | string | null
  kickoff_player_name?: string
  kickoff_return_player_id?: number | string | null
  kickoff_return_player_name?: string | null
  kickoff_safety: boolean
  kickoff_tb: boolean
  lag_EP_end?: number
  lag_HA_score_diff?: number
  lag_awayScore: number
  lag_change_of_pos_team: boolean
  lag_half?: number
  lag_homeScore: number
  lag_pos_score_diff: number
  lag_pos_team: number
  lag_scoringPlay?: boolean
  late_down: boolean
  late_down_pass: boolean
  late_down_rush: boolean
  lead_half: number
  lead_play_type?: string
  lead_pos_team?: number
  lead_pos_team2?: number
  lead_scoringPlay: boolean
  lead_start_distance: number
  lead_start_down: number
  lead_start_team: string
  lead_start_yardsToEndzone: number
  lead_text: string
  lead_wp_before?: number
  lead_wp_before2?: number
  lead_wp_before2_naive?: number
  lead_wp_before_naive?: number
  line_yards?: unknown
  make_fg_wp?: number
  middle_8: boolean
  miss_fg_wp?: number
  modelInputs: ProcessedModelInputs
  modified: string
  net_HA_score_pts?: number
  new_distance: number
  new_down: number
  non_fumble_sack: boolean
  offense_score_play: boolean
  open_field_yards?: number
  opp_highlight_yards?: number
  opportunity_run: boolean
  orig_play_type: string
  overUnder: number
  pass: boolean
  pass_attempt: boolean
  pass_breakup: boolean
  pass_breakup_player_id?: number
  pass_breakup_player_name?: string
  pass_breakup_team: number
  pass_depth?: string
  air_yards?: number
  yards_after_catch?: number
  air_yardsToEndzone?: number
  pass_direction?: string
  pass_epa?: number
  pass_oe?: number
  pass_td: boolean
  pass_weight?: number
  passer_player_id?: number
  passer_player_name?: string
  passing_down: boolean
  pen_epa?: number
  pen_weight?: number
  penalized_team?: number
  penalty_assessed_on_kickoff?: boolean
  penalty_1st_conv: boolean
  penalty_declined: boolean
  penalty_detail?: string
  penalty_flag: boolean
  penalty_in_text: boolean
  penalty_no_play: boolean
  penalty_offset: boolean
  penalty_safety: boolean
  penalty_text?: string
  penalty_yards_signed: number
  period: number
  "period.number": number
  play: boolean
  "pointAfterAttempt.abbreviation"?: string
  "pointAfterAttempt.id"?: number
  "pointAfterAttempt.text"?: string
  "pointAfterAttempt.value"?: number
  pos_fumble_lost: boolean
  pos_score_diff: number
  pos_score_diff_end: number
  pos_score_diff_start: number
  pos_score_pts: number
  pos_team: number
  pos_team_score: number
  pos_unit: string
  power_rush_attempt?: boolean
  power_rush_success?: boolean
  priority: boolean
  prob_2pt?: number
  prog_drive_EPA?: number
  prog_drive_WPA: number
  punt: boolean
  punt_block_player_id?: number | string | null
  punt_block_player_name?: string
  punt_block_return_player_id?: number | string | null
  punt_block_return_player_name?: string | null
  punt_blocked: boolean
  punt_downed: boolean
  punt_fair_catch: boolean
  punt_oob: boolean
  punt_play: boolean
  punt_return_player_id?: number | string | null
  punt_return_player_name?: string
  punt_return_team?: number
  punt_safety: boolean
  punt_tb: boolean
  punt_team?: number
  punt_wp?: number
  punt_wp_diff?: number
  punter_player_id?: number
  punter_player_name?: string
  qbr_epa: number
  receiver_player_id?: number
  receiver_player_name?: string
  recovery_team?: unknown
  recovery_team_2?: unknown
  return_team?: number
  rush: boolean
  rush_direction?: string
  rush_epa?: number
  rush_td: boolean
  rush_weight?: number
  rusher_player_id?: number
  rusher_player_name?: string
  rz_play: boolean
  sack: boolean
  sack_epa?: number
  sack_player_id?: number
  sack_player_id2?: number | string | null
  sack_player_name?: string
  sack_player_name2?: string | null
  sack_players?: unknown
  sack_team: number
  sack_vec: boolean
  sack_weight?: number
  safety: boolean
  scoringPlay: boolean
  scoring_opp: boolean
  scoring_play: boolean
  scrimmage_play: boolean
  season: number
  seasonType: number
  second_level_yards?: number
  sequenceNumber: number
  short_rush_attempt?: boolean
  short_rush_success?: boolean
  sp: boolean
  standard_down: boolean
  start: ProcessedPlayState
  "start.ExpScoreDiff": number
  "start.ExpScoreDiff_Time_Ratio": number
  "start.ExpScoreDiff_Time_Ratio_touchback": number
  "start.ExpScoreDiff_touchback": number
  "start.TimeSecsRem": number
  "start.adj_TimeSecsRem": number
  "start.awayScore": number
  "start.awayTeamTimeouts": number
  "start.defPosTeamTimeouts": number
  "start.def_pos_team.id": number
  "start.def_pos_team.name": string
  "start.def_pos_team_score": number
  "start.elapsed_share": number
  "start.homeScore": number
  "start.homeTeamTimeouts": number
  "start.is_home": boolean
  "start.pos_score_diff": number
  "start.pos_team.id": number
  "start.pos_team.name": string
  "start.pos_team_receives_2H_kickoff": boolean
  "start.pos_team_score": number
  "start.pos_team_spread": number
  "start.spread_time": number
  "start.yard": number
  "start.yardsToEndzone.touchback": number
  statYardage: number
  status_type_completed: boolean
  stopped_run: boolean
  stuffed_run: boolean
  target: boolean
  td_check: boolean
  td_play: boolean
  teamParticipants: ESPNPlayTeamParticipant[]
  text: string
  text_dupe: boolean
  touchdown: boolean
  turnover_team?: number
  turnover_vec: boolean
  two_point_conv_result?: unknown
  two_pt_recommendation?: string
  two_pt_wp?: number
  two_pt_wp_diff?: number
  type: ESPNPlayType
  under_2: boolean
  wallclock: string
  week: number
  weight: number
  winProbability: ProcessedWinProbability
  wp_after: number | null
  wp_after_naive: number
  wp_before: number | null
  wp_before_naive: number
  wp_fail?: number
  wp_succeed?: number
  wp_touchback: number
  wp_touchback_naive: number
  wpa: number | null
  wpa_naive: number
  xp_wp?: number
  xpass?: number
  yds_fg?: unknown
  yds_fumble_return?: unknown
  yds_int_return?: unknown
  yds_kickoff?: unknown
  yds_kickoff_return?: number
  yds_penalty?: string
  yds_punt_gained?: number
  yds_punt_return?: number
  yds_punted?: number
  yds_receiving?: number
  yds_rushed?: number
  yds_sacked?: number
}

export interface ProcessedDrive {
    id: string
    description: string
    team: ESPNPlayTeam
    start: {
        period: { type: string, number: number }
        clock: ESPNGameClock
        yardLine: number
        text: string
    }
    end: {
        period: { type: string, number: number }
        clock: ESPNGameClock
        yardLine: number
        text: string
    }
    timeElapsed: { displayValue: string }
    yards: number
    isScore: boolean
    offensivePlays: number
    result: string
    shortDisplayResult: string
    displayResult: string
    plays: ProcessedPlay[]
}

type ProcessedGameTeamInfo = {
    away: ESPNTeam
    home: ESPNTeam
}

export interface ProcessedGame {
    id: number
    count: number
    advBoxScore: ProcessedBoxScore
    advBoxScoreSpans: Record<string, ProcessedBoxScore>
    /** the full-game box without garbage-time plays (python/span_box.py non_garbage_box); college, only when the game had garbage time */
    advBoxScoreNonGarbage?: ProcessedBoxScore
    plays: ProcessedPlay[]
    drives: { previous?: ProcessedDrive[], current?: ProcessedDrive }
    scoringPlays: ProcessedPlay[]
    /** 'game-story': sdv-py's game story of a final (python/game_story.py); absent before the final or on an older pin */
    gameStory?: GameStory
    /** who-won-on-paper share + margins, computed server-side (paper_index.py) */
    paperIndex?: {
        homeShare: number
        margins: Record<string, number>
        /** per margin, its push on homeShare in log-odds (weight x margin); same keys as margins */
        impact?: Record<string, number>
        /** per margin, its importance in the model (weight x spread); the table's tie-break after impact */
        importance?: Record<string, number>
        teams: Record<string, Record<string, number>>
        byPeriod: Record<string, { homeShare: number; margins: Record<string, number>; impact?: Record<string, number> }>
    }
    winprobability: ESPNWinProbability[]
    homeTeamSpread: number
    overUnder: number
    header: ESPNGameHeader
    /** only present when the request carried `?source=` (the 'source-switch'
     *  path: an admin's ?source= or a pin); the API stamps which feed actually produced the game */
    provenance?: {
        source: string
        requested: string
        fallback_used: boolean
        contract_version: string | null
        contract_sha: string | null
    }
    /** an NFL final's air yards (python/nfl_air_yards.py): 'nfl' every charted throw, 'espn' ESPN's completions for good,
     *  'waiting' the NFL's are not published yet, so no long-lived copy may be kept. Absent on any other game */
    airYardsSource?: 'nfl' | 'espn' | 'waiting'
    /** data-quality verdict for THIS response (python/qa.py, docs/qa-payload.md
     *  on GOP #265). Absent on a deploy that predates it; `null` when neither
     *  the packaged gate nor the live rules could speak -- a documented state,
     *  never "clean". Observability: only the player game log's live badge
     *  renders any of it, and only for an in-progress game. */
    qa?: {
        ok: boolean
        /** null when the pin carries no `sportsdataverse.validation` */
        n_errors: number | null
        n_warnings: number | null
        top_rules: { rule: string, n: number, severity: string }[]
        contract_ok: boolean | null
        gop_ok: boolean | null
        provenance: {
            source: string
            requested: string | null
            fallback_used: boolean
            sdv_version: string | null
            sdv_sha: string | null
        }
        /** null unless the game is in progress */
        live: {
            ok: boolean
            /** error tier: the page we rendered is wrong */
            findings: { rule: string, n: number, sample?: unknown, severity?: string }[]
            /** warn/info tier: the source misbehaved */
            anomalies?: { rule: string, n: number, sample?: unknown, severity?: string }[]
            polls: number
            since: string
        } | null
    } | null
    broadcasts: ESPNGeoBroadcast[]
    season: ESPNSeason
    gei?: number
    /** when /process built the payload; absent until the processor sends it */
    updatedAt?: string
    /** sportsdataverse-py's drive summary for the whole game (python/app.py); the Drives panel's summary reads it. */
    driveSummary?: DriveSummary | null
    teamInfo: ProcessedGameTeamInfo
}
