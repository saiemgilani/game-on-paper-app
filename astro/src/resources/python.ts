import type { DriveSummary } from '../utils/driveSummary';
import type { GameStory } from '../utils/gameStory';
import { getSecret } from "astro:env/server"
import { env } from 'cloudflare:workers'
import cacheGenerationFile from '../../../python/CACHE_GENERATION?raw'
import type { ESPNGameClock, ESPNGameHeader, ESPNGeoBroadcast, ESPNPlayTeam, ESPNPlayTeamParticipant, ESPNPlayType, ESPNSeason, ESPNStatus, ESPNTeam, ESPNWinProbability } from "./espn"
import { apiHeaders, wrappedFetch } from "../utils/telemetry"
import { type League } from "../utils/league"
import type { EspnPlayerRow, EspnTeamRow } from "../utils/officialBox"
import { CARD_MAX_AGE, cardState, type CardState, type CardVariant } from "../utils/shareTags"
import { liveCopyOn, sharedLiveCopy, type LiveRead } from "./liveCopy"

export interface ProcessedModelInput {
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

export interface ProcessedAdvancedMetric {
    before: number
    after: number
    added: number
}

export interface ProcessedPlayState {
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

export interface ProcessedModelInputs {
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
  adj_rush_yardage: any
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
  fg_block_player_id: any
  fg_block_player_name: any
  fg_kicker_player_id?: number
  fg_kicker_player_name?: string
  fg_made: boolean
  fg_make_prob?: number
  fg_return_player_id: any
  fg_return_player_name: any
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
  fumble_player_id: any
  fumble_player_name: any
  fumble_recovered: boolean
  fumble_recovered_player_id: any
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
  interception_player_id: any
  interception_player_name: any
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
  kickoff_player_id: any
  kickoff_player_name?: string
  kickoff_return_player_id: any
  kickoff_return_player_name: any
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
  line_yards: any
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
  punt_block_player_id: any
  punt_block_player_name?: string
  punt_block_return_player_id: any
  punt_block_return_player_name: any
  punt_blocked: boolean
  punt_downed: boolean
  punt_fair_catch: boolean
  punt_oob: boolean
  punt_play: boolean
  punt_return_player_id: any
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
  recovery_team: any
  recovery_team_2: any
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
  sack_player_id2: any
  sack_player_name?: string
  sack_player_name2: any
  sack_players: any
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
  two_point_conv_result: any
  two_pt_recommendation?: string
  two_pt_wp?: number
  two_pt_wp_diff?: number
  type: ESPNPlayType
  under_2: boolean
  wallclock: string
  week: number
  weight: number
  winProbability: ProcessedAdvancedMetric
  wp_after: number
  wp_after_naive: number
  wp_before: number
  wp_before_naive: number
  wp_fail?: number
  wp_succeed?: number
  wp_touchback: number
  wp_touchback_naive: number
  wpa: number
  wpa_naive: number
  xp_wp?: number
  xpass?: number
  yds_fg: any
  yds_fumble_return: any
  yds_int_return: any
  yds_kickoff: any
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

export interface ProcessedBoxScore {
  defensive: ProcessedDefensiveBoxScore[]
  drives: ProcessedDriveBoxScore[]
  pass: ProcessedPassingBoxScore[]
  receiver: ProcessedReceivingBoxScore[]
  rush: ProcessedRushingBoxScore[]
  situational: ProcessedSituationalBoxScore[]
  team: ProcessedTeamBoxScore[]
  turnover: ProcessedTurnoverBoxScore[]
  // usage / situational / special-teams sections (sportsdataverse.football.usage_box);
  // absent from processors older than the box, so every consumer treats them as optional
  player_usage?: ProcessedPlayerUsage[]
  position_group_usage?: ProcessedPositionGroupUsage[]
  tackles?: ProcessedTackle[]
  position_group_tackles?: ProcessedPositionGroupTackle[]
  team_usage?: ProcessedTeamUsage[]
  drive_scripting?: ProcessedDriveScripting[]
  st_kickers?: ProcessedSTKicker[]
  st_punters?: ProcessedSTPunter[]
  st_returners?: ProcessedSTReturner[]
  st_blocks?: ProcessedSTBlock[]
  st_team?: ProcessedSTTeam[]
  // ESPN's own summary box, parsed by sportsdataverse.football.espn_box: the source of
  // the game page's counting stats (utils/officialBox.ts). Full-game only.
  espn_team?: EspnTeamRow[]
  espn_players?: EspnPlayerRow[]
}

/** Shared usage counters: one row per (team, player) or (team, position group). */
export interface ProcessedUsageCounts {
  pos_team: number
  rushes: number
  targets: number
  receptions: number
  touches: number
  opportunities: number
  rush_yards: number
  receiving_yards: number
  first_downs: number
  touchdowns: number
  fd_or_td: number
  explosive_plays: number
  successful_plays: number
  epa: number
  /** epa split into its rush and target parts (sportsdataverse-py #1486); absent from a payload built before it */
  rush_epa?: number | null
  target_epa?: number | null
  rz_rushes: number
  rz_targets: number
  rz_touches: number
  rz_touchdowns: number
  so_rushes: number
  so_targets: number
  so_touches: number
  so_touchdowns: number
  third_down_opportunities: number
  third_down_conversions: number
  third_down_expected: number | null
  fd_td_rate: number | null
  explosive_rate: number | null
  success_rate: number | null
  epa_per_opportunity: number | null
  rz_touchdown_rate: number | null
  so_touchdown_rate: number | null
  third_down_rate: number | null
  third_down_over_expected: number | null
  epa_per_rush?: number | null
  epa_per_target?: number | null
  target_share: number | null
  first_down_share: number | null
  touch_share: number | null
}

export interface ProcessedPlayerUsage extends ProcessedUsageCounts {
  player_id: string | null
  player_name: string | null
  position_group: string | null
}

export interface ProcessedPositionGroupUsage extends ProcessedUsageCounts {
  position_group: string
}

export interface ProcessedTackle {
  def_pos_team: number
  player_id: string
  player_name: string | null
  position_group: string | null
  tackles: number
  assists: number
  tackle_points: number
  team_tackle_points: number
  tackle_share: number | null
}

export interface ProcessedPositionGroupTackle {
  def_pos_team: number
  position_group: string
  tackles: number
  assists: number
  tackle_points: number
  team_tackle_points: number
  tackle_share: number | null
}

export interface ProcessedTeamUsage {
  pos_team: number
  plays: number
  rushes: number
  targets: number
  completions: number
  first_downs: number
  touchdowns: number
  explosive_plays: number
  successful_plays: number
  epa: number
  third_down_opportunities: number | null
  third_down_conversions: number | null
  third_down_expected: number | null
  third_down_rate: number | null
  third_down_over_expected: number | null
  success_rate: number | null
  explosive_rate: number | null
  epa_per_play: number | null
  rz_plays: number | null
  rz_successes: number | null
  rz_epa: number | null
  rz_touchdowns: number | null
  rz_targets: number | null
  rz_rushes: number | null
  rz_trips: number | null
  rz_points: number | null
  rz_touchdown_rate: number | null
  rz_points_per_trip: number | null
  rz_success_rate: number | null
  rz_epa_per_play: number | null
  so_plays: number | null
  so_successes: number | null
  so_epa: number | null
  so_touchdowns: number | null
  so_targets: number | null
  so_rushes: number | null
  so_trips: number | null
  so_points: number | null
  so_touchdown_rate: number | null
  so_points_per_trip: number | null
  so_success_rate: number | null
  so_epa_per_play: number | null
}

export interface ProcessedDriveScripting {
  pos_team: number
  script: 'scripted' | 'non_scripted'
  drives: number
  plays: number
  epa: number
  successes: number
  yards: number
  points: number
  touchdowns: number
  scoring_opps: number
  epa_per_play: number | null
  success_rate: number | null
  yards_per_play: number | null
  points_per_drive: number | null
  touchdown_rate: number | null
  scoring_opp_rate: number | null
}

export interface ProcessedSTKicker {
  pos_team: number
  player_id: string | null
  player_name: string | null
  kickoffs: number
  kickoff_yards: number
  kickoff_touchbacks: number
  kickoff_onside: number
  kickoff_out_of_bounds: number
  kickoff_returns_allowed: number
  kickoff_return_yards_allowed: number
  kickoff_return_tds_allowed: number
  kickoff_epa: number
  fg_attempts: number
  fg_made: number
  fg_long: number | null
  fg_blocked: number
  fg_0_39_attempts: number
  fg_0_39_made: number
  fg_40_49_attempts: number
  fg_40_49_made: number
  fg_50_plus_attempts: number
  fg_50_plus_made: number
  fg_epa: number
  xp_attempts: number
  xp_made: number
  kickoff_avg: number | null
  kickoff_touchback_rate: number | null
  kickoff_return_avg_allowed: number | null
  fg_pct: number | null
  xp_pct: number | null
}

export interface ProcessedSTPunter {
  pos_team: number
  player_id: string | null
  player_name: string | null
  punts: number
  punt_yards: number
  punt_long: number | null
  punt_touchbacks: number
  punt_inside_20: number
  punt_fair_catches: number
  punt_downed: number
  punt_out_of_bounds: number
  punt_blocked: number
  punt_returns_allowed: number
  punt_return_yards_allowed: number
  punt_return_tds_allowed: number
  punt_epa: number
  punt_avg: number | null
  punt_net_yards: number
  punt_net_avg: number | null
  punt_inside_20_rate: number | null
  punt_return_avg_allowed: number | null
}

export interface ProcessedSTReturner {
  pos_team: number
  player_id: string | null
  player_name: string | null
  kick_returns: number
  kick_return_yards: number
  kick_return_long: number | null
  kick_return_tds: number
  kick_return_epa: number
  punt_returns: number
  punt_return_yards: number
  punt_return_long: number | null
  punt_return_tds: number
  punt_return_epa: number
  kick_return_avg: number | null
  punt_return_avg: number | null
}

export interface ProcessedSTBlock {
  def_pos_team: number
  player_id: string | null
  player_name: string | null
  punt_blocks: number
  fg_blocks: number
  blocks: number
}

export interface ProcessedSTTeam {
  pos_team: number
  kickoffs: number
  kickoff_touchbacks: number
  kickoff_returns_allowed: number
  kickoff_return_yards_allowed: number
  kickoff_return_tds_allowed: number
  kickoff_epa: number
  kick_returns: number
  kick_return_yards: number
  kick_return_tds: number
  kick_return_epa: number
  punts: number
  punt_yards: number
  punt_touchbacks: number
  punts_blocked: number
  punt_returns_allowed: number
  punt_return_yards_allowed: number
  punt_return_tds_allowed: number
  punt_epa: number
  punt_returns: number
  punt_return_yards: number
  punt_return_tds: number
  punt_return_epa: number
  fg_attempts: number
  fg_made: number
  fgs_blocked: number
  fg_epa: number
  // the blocks-by columns join in only when a kick was blocked in the game
  punt_blocks_by?: number
  fg_blocks_by?: number
  punt_net_yards: number
  kickoff_touchback_rate: number | null
  kickoff_return_avg_allowed: number | null
  punt_net_avg: number | null
  punt_return_avg_allowed: number | null
  kick_return_avg: number | null
  punt_return_avg: number | null
  fg_pct: number | null
}

export interface ProcessedDefensiveBoxScore {
  TFL: number
  TFL_pass: number
  TFL_rush: number
  def_int: number
  def_pos_team: number
  drive_stopped_rate: number
  fumbles: number
  havoc_total: number
  havoc_total_pass: number
  havoc_total_pass_rate: number
  havoc_total_rate: number
  havoc_total_rush: number
  havoc_total_rush_rate: number
  num_pass_plays: number
  pass_breakups: number
  sacks: number
  sacks_rate: number
  scrimmage_plays: number
}

export interface ProcessedDriveBoxScore {
  avg_field_position: number
  /** EP of the average drive start on the league's field-position curve; null when the team had no drive in the window */
  avg_start_ep?: number | null
  drive_total_available_yards: number
  drive_total_gained_yards: number
  drive_total_gained_yards_rate: number
  drives: number
  plays_per_drive: number
  pos_team: number
  total_plays: number
  total_yards: number
  yards_per_drive: number
}

export interface ProcessedPassingBoxScore {
  Att: number
  Comp: number
  EPA: number
  EPA_per_Play: number
  Int: number
  Pass_TD: number
  SR: number
  Sck: number
  SckYds: number
  WPA: number
  YPA: number
  Yds: number
  athlete_name: string
  exp_qbr: number
  pass_epa: number
  passer_player_name: string
  pen_epa: number
  pos_team: number
  qbr_epa: number
  rush_epa: number
  sack_epa: number
  spread: number
  CompPct?: number
  xCompPct?: number
  CPOE?: number
  AirYds?: number | null
  aDOT?: number | null
  CompAirYds?: number | null
  YAC?: number | null
  AirYdsPct?: number | null
}

export interface ProcessedReceivingBoxScore {
  EPA: number
  EPA_per_Play: number
  Fum: number
  Fum_Lost: number
  Rec: number
  Rec_TD: number
  SR: number
  Tar: number
  WPA: number
  YPT: number
  Yds: number
  pos_team: number
  receiver_player_name: string
  AirYds?: number | null
  aDOT?: number | null
  CompAirYds?: number | null
  YAC?: number | null
  AirYdsPct?: number | null
}

export interface ProcessedRushingBoxScore {
  Car: number
  EPA: number
  EPA_per_Play: number
  Fum: number
  Fum_Lost: number
  Rush_TD: number
  SR: number
  WPA: number
  YPC: number
  Yds: number
  pos_team: number
  rusher_player_name: string
}

export interface ProcessedSituationalBoxScore {
  EPA_early_down: number
  EPA_early_down_pass: number
  EPA_early_down_pass_per_play: number
  EPA_early_down_per_play: number
  EPA_early_down_rush: number
  EPA_early_down_rush_per_play: number
  EPA_late_down: number
  EPA_late_down_pass: number
  EPA_late_down_pass_per_play: number
  EPA_late_down_per_play: number
  EPA_late_down_rush: number
  EPA_late_down_rush_per_play: number
  EPA_middle_8: number
  EPA_middle_8_pass: number
  EPA_middle_8_pass_per_play: number
  EPA_middle_8_per_play: number
  EPA_middle_8_rush: number
  EPA_middle_8_rush_per_play: number
  EPA_middle_8_success: number
  EPA_middle_8_success_pass: number
  EPA_middle_8_success_pass_rate: number
  EPA_middle_8_success_rate: number
  EPA_middle_8_success_rush: number
  EPA_middle_8_success_rush_rate: number
  EPA_passing_down: number
  EPA_passing_down_per_play: number
  EPA_standard_down: number
  EPA_standard_down_per_play: number
  EPA_success: number
  EPA_success_early_down: number
  EPA_success_early_down_pass: number
  EPA_success_early_down_pass_rate: number
  EPA_success_early_down_rate: number
  EPA_success_early_down_rush: number
  EPA_success_early_down_rush_rate: number
  EPA_success_late_down: number
  EPA_success_late_down_pass: number
  EPA_success_late_down_pass_rate: number
  EPA_success_late_down_rate: number
  EPA_success_late_down_rush: number
  EPA_success_late_down_rush_rate: number
  EPA_success_pass: number
  EPA_success_pass_rate: number
  EPA_success_passing_down: number
  EPA_success_passing_down_rate: number
  EPA_success_rate: number
  EPA_success_rate_rz: number
  EPA_success_rate_third: number
  EPA_success_rush: number
  EPA_success_rush_rate: number
  EPA_success_rz: number
  EPA_success_standard_down: number
  EPA_success_standard_down_rate: number
  EPA_success_third: number
  early_down_first_down: number
  early_down_first_down_rate: number
  early_down_pass: number
  early_down_pass_rate: number
  early_down_rush: number
  early_down_rush_rate: number
  early_downs: number
  late_down_avg_distance: number
  late_down_first_down: number
  late_down_first_down_rate: number
  late_down_pass: number
  late_down_pass_rate: number
  late_down_rush: number
  late_down_rush_rate: number
  late_downs: number
  middle_8: number
  middle_8_pass: number
  middle_8_pass_rate: number
  middle_8_rush: number
  middle_8_rush_rate: number
  pos_team: number
}

export interface ProcessedTeamBoxScore {
  EPA_explosive: number
  EPA_explosive_passing: number
  EPA_explosive_passing_rate: number
  EPA_explosive_rate: number
  EPA_explosive_rushing: number
  EPA_explosive_rushing_rate: number
  EPA_fg: number
  EPA_kickoff: number
  EPA_non_explosive: number
  EPA_non_explosive_passing: number
  EPA_non_explosive_passing_per_play: number
  EPA_non_explosive_per_play: number
  EPA_non_explosive_rushing: number
  EPA_non_explosive_rushing_per_play: number
  EPA_overall_off: number
  EPA_overall_offense: number
  EPA_overall_total: number
  EPA_passing_overall: number
  EPA_passing_per_play: number
  EPA_penalty: number
  EPA_per_play: number
  EPA_plays: number
  EPA_punt: number
  EPA_rushing_overall: number
  EPA_rushing_per_play: number
  EPA_rushing_power?: number
  EPA_rushing_power_per_play?: number
  EPA_sp: number
  EPA_special_teams: number
  first_downs_created: number
  first_downs_created_rate: number
  kickoff_plays: number
  line_yards: number
  line_yards_per_carry: number
  off_yards: number
  open_field_yards: number
  pass_yards: number
  passes: number
  passes_rate: number
  pos_team: number
  rush_yards: number
  rushes: number
  rushes_rate: number
  rushing_highlight: number
  rushing_highlight_rate: number
  rushing_highlight_yards: number
  rushing_highlight_yards_per_opp: number
  rushing_opportunity: number
  rushing_opportunity_rate: number
  rushing_power?: number
  rushing_power_rate: number
  rushing_power_success?: number
  rushing_power_success_rate?: number
  rushing_stopped: number
  rushing_stopped_rate: number
  rushing_stuff: number
  rushing_stuff_rate: number
  scrimmage_plays: number
  second_level_yards: number
  special_teams_plays: number
  total_off_yards: number
  total_pen_yards: number
  total_yards: number
  yards_per_pass: number
  /** sack-inclusive, (pass_yards + sack_yards) / passes; absent from a game processed before sportsdataverse emitted it */
  yards_per_dropback?: number
  yards_per_play: number
  yards_per_rush: number
}

export interface ProcessedTurnoverBoxScore {
  Int: number
  expected_turnover_margin: number
  expected_turnovers: number
  fumbles_lost: number
  fumbles_recovered: number
  pass_breakups: number
  pos_team: number
  total_fumbles: number
  turnover_luck: number
  turnover_margin: number
  turnovers: number
}

export type ProcessedTeamMetricBoxScore = ProcessedTurnoverBoxScore | ProcessedTeamBoxScore | ProcessedDefensiveBoxScore | ProcessedDriveBoxScore | ProcessedSituationalBoxScore;

export type ProcessedGameTeamInfo = {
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
    /** the same summary per span (python/app.py). Still sent, no longer read: kept so the type matches the payload
     * until the processor stops sending it. */
    driveSummarySpans?: Record<string, DriveSummary> | null
    teamInfo: ProcessedGameTeamInfo
}

const PYTHON_HTTP_URL = getSecret("PYTHON_HTTP_URL") || 'http://python:5000';
const PYTHON_HTTP_TOKEN = getSecret("PYTHON_HTTP_TOKEN");
// nginx refuses an API call without it (utils/telemetry.ts apiHeaders)
const GOP_ORIGIN_KEY = getSecret("GOP_ORIGIN_KEY");
export const APP_VERSION = getSecret("APP_VERSION") || "dev";
// What the API's responses depend on: the python/ tree and the sportsdataverse-py
// the deployed API reports installing (deploy.yml). Keying the API-layer cache on this, not on
// APP_VERSION, keeps a deploy that changes neither from re-processing every game:
// on 2026-10-29 each deploy sent the whole crawl to a cold, ~17-games-a-minute API.
export const PROCESSOR_VERSION = getSecret("PROCESSOR_VERSION") || APP_VERSION;

function cleanUpBoxScores(baseData: any[], pbp: ProcessedGame): any[] {
    const statKeys = baseData.length > 0 ? Object.keys(baseData[0]) : []
    let teamKey = "pos_team"
    if (statKeys.length > 0 && statKeys.includes("def_pos_team")) {
        teamKey = "def_pos_team"
    }

    baseData.sort((a: any, b: any) => {
        if (a[teamKey] == pbp.teamInfo.away.id && b[teamKey] == pbp.teamInfo.home.id) {
            return -1;
        } else if (b[teamKey] == pbp.teamInfo.away.id && a[teamKey] == pbp.teamInfo.home.id) {
            return 1;
        } else {
            return 0;
        }
    });

    return baseData
}

// Payloads retrieveProcessedGame served from an older generation's copy because today's processing failed, with how long
// a page rendered from one may be kept (routes/game.ts): cached for the final-game TTL, the old copy would outlive the
// failure by a year. How long depends on why it failed (olderCopyHold).
const OLDER_COPY = new WeakMap<object, number>();
/** seconds a page rendered from `game` may be cached, when it is an older generation's copy; null when it is not one */
export const olderCopyMaxAge = (game: ProcessedGame | null | undefined): number | null => (game != null ? OLDER_COPY.get(game) ?? null : null);
// 'live-shared-copy': the older copies that are a live game's last shared copy (resources/liveCopy.ts), not a final's
const STALE_LIVE = new WeakSet<object>();
export const isStaleLiveCopy = (game: ProcessedGame | null | undefined): boolean => game != null && STALE_LIVE.has(game);

/**
 * How long a page rendered from an older copy is kept, by why today's processing failed. A busy, timed-out or unreachable
 * processor passes: asked again in 5 minutes. Another 5xx may be this game crashing the processor every time: an hour, so
 * a crawl does not send it to the processor every 5 minutes for good. A game that no longer processes (a 4xx, or an answer
 * the page cannot shape, such as one without plays) is asked again in a day.
 */
export function olderCopyHold(answered: boolean, e: unknown): number {
    if (answered) return 24 * 60 * 60;
    if (!(e instanceof ProcessorError)) return 5 * 60;
    if (e.status === 503 || e.status === 504) return 5 * 60;
    return e.status >= 500 ? 60 * 60 : 24 * 60 * 60;
}

/**
 * `fallbackOnRetired`: `source` is a pin (utils/sourceOverride.ts), so a 400 falls back to ESPN; see requestProcess.
 * `notFoundTtl`: how long the edge holds a processor 404 (requestProcessor).
 * `settled`: the game is a settled final, so its payload is read from and kept in R2 (settledKey).
 * `live`: ESPN calls the game in progress, so with 'live-shared-copy' on it is read through the shared live copy
 * (requestProcessLive); a refresh that failed renders the last copy, marked like an older generation's (olderCopyMaxAge).
 */
export async function retrieveProcessedGame(gameId: string | number, cacheTTL: number, league: League = 'cfb', source?: string, fallbackOnRetired = false, notFoundTtl = 1, settled = false, live = false): Promise<ProcessedGame> {
    // a `source` (the 'source-switch' path: an admin's ?source= or a pin) never reaches R2: the key carries none
    const key = settled && !source ? settledKey(league, gameId) : null;
    const read = key ? await readSettled(key) : null;
    const stored = typeof read === 'string' ? read : null;
    if (stored !== null) {
        try {
            return shapeProcessedGame(parsePlays(gameId, stored));
        } catch (e) {
            // an unusable copy is processed again below, and the fresh payload replaces it
            console.warn(`settled-final ${key} unusable, processing again: ${e}`);
        }
    }
    let content: string;
    let pbp: ProcessedGame;
    let answered = false;
    try {
        const got = await requestProcessLive(gameId, cacheTTL, league, source, fallbackOnRetired, notFoundTtl, live);
        content = got.text;
        answered = true;
        pbp = shapeProcessedGame(parsePlays(gameId, content));
        if (got.stale) {
            OLDER_COPY.set(pbp, cacheTTL);
            STALE_LIVE.add(pbp);
        }
        await got.keep(); // a live payload is shared only once it has shaped
    } catch (e) {
        // A re-key (a CACHE_GENERATION bump) must not cost a page its last good copy: a final ESPN no longer serves,
        // or that no longer processes, renders from the previous generation's copy. It is served, never carried
        // forward, and marked (olderCopyMaxAge) so the page that renders it is cached briefly: the next render asks the
        // processor again.
        // Newest first, and only while R2 answers: a read that failed is not a missing copy, so walking past it could
        // serve an older generation's numbers (the ones its bump replaced) when a newer copy exists. Stopping there also
        // keeps a stalled R2 to one wait here, however many generations there are.
        for (const previous of key && read !== READ_FAILED ? previousSettledKeys(league, gameId) : []) {
            const old = await readSettled(previous);
            if (old === READ_FAILED) break;
            if (old === null) continue;
            try {
                const fallback = shapeProcessedGame(parsePlays(gameId, old));
                console.warn(`settled-final ${key} could not be processed again, serving ${previous}: ${e}`);
                OLDER_COPY.set(fallback, olderCopyHold(answered, e));
                return fallback;
            } catch { /* this old copy is no better: try an older one, else the original error stands */ }
        }
        throw e;
    }
    // kept only once it has rendered: a payload this cannot shape must not be kept for good
    if (key) await writeSettled(key, content);
    return pbp;
}

function shapeProcessedGame(processed: ProcessedGame): ProcessedGame {
    const pbp: ProcessedGame = {
        ...processed,
        scoringPlays: processed.plays.filter((p: ProcessedPlay) => ("scoringPlay" in p) && (p.scoringPlay == true)),
    };

    for (let [key, baseData] of Object.entries(pbp.advBoxScore || {})) {
        baseData = cleanUpBoxScores(baseData, pbp);
    }

    if (!pbp.advBoxScoreSpans) {
        pbp.advBoxScoreSpans = {}
    }

    for (let [span, advBoxScore] of Object.entries(pbp.advBoxScoreSpans)) {
        for (let [key, baseData] of Object.entries(advBoxScore || {})) {
            baseData = cleanUpBoxScores(baseData, pbp);
        }
    }

    pbp.advBoxScoreSpans["all"] = pbp.advBoxScore;

    for (const baseData of Object.values(pbp.advBoxScoreNonGarbage ?? {})) {
        cleanUpBoxScores(baseData, pbp);
    }

    const homeTeamId = parseInt(pbp.teamInfo.home.id);
    const awayTeamId = parseInt(pbp.teamInfo.away.id);
    const status = pbp.header.competitions[0].status
    if (pbp != null && status.type.completed == true) {
        if (pbp.plays[pbp.plays.length - 1].pos_team == homeTeamId && (pbp.plays[pbp.plays.length - 1].homeScore > pbp.plays[pbp.plays.length - 1].awayScore)) {
            pbp.plays[pbp.plays.length - 1].winProbability.after = 1.0
        } else if (pbp.plays[pbp.plays.length - 1].pos_team == awayTeamId && (pbp.plays[pbp.plays.length - 1].homeScore < pbp.plays[pbp.plays.length - 1].awayScore)) {
            pbp.plays[pbp.plays.length - 1].winProbability.after = 1.0
        } else {
            pbp.plays[pbp.plays.length - 1].winProbability.after = 0.0
        }

        pbp.gei = calculateGEI(pbp.plays, homeTeamId)
    }

    return pbp;
}

function calculateGEI(plays: ProcessedPlay[], homeTeamId: string | number): number {
    var wpDiffs = []
    for (var i = 0; i < plays.length; i++) {
        let play = plays[i]

        var nextPlay = null;
        if ((i + 1) >= plays.length) {
            nextPlay = null
        } else {
            nextPlay = plays[i + 1]
        }
        
        function calculateHomeWP(play: ProcessedPlay) {
            let offWP = play != null ? play.winProbability.before : 0.0
            let defWP = 1.0 - offWP
            
            let homeWP = (play.pos_team == homeTeamId) ? offWP : defWP
            return homeWP
        }
        
        // The last play's "next" home WP is the result, whoever has the ball:
        // keying it on possession flipped it whenever the away team took the
        // final snap. 0.5 for a tie (NFL).
        const finalWP = (play.homeScore > play.awayScore) ? 1.0 : (play.homeScore < play.awayScore) ? 0.0 : 0.5
        let nextPlayWP = (nextPlay != null) ? calculateHomeWP(nextPlay) : finalWP
        
        wpDiffs.push((nextPlayWP - calculateHomeWP(play)))
    }

    let normalizeFactor = (plays.length == 0) ? 0 : (179.01777401608126 / plays.length)
    let gei = wpDiffs.map(p => Math.abs(p)).reduce((acc, val) => acc + val)
    return normalizeFactor * gei
}

/** What `GET /{league}/{id}/sources` answers: the contract's registry. */
export interface GameSources {
    /** the league's failover order, ESPN first and terminal */
    sources: string[]
    contract_version: string | null
    contract_sha: string | null
}

/**
 * The processing sources the deployed sportsdataverse-py offers for a league.
 *
 * Only the admin tools call this, and it is a small static list per deploy, so
 * it is keyed on PROCESSOR_VERSION exactly like the processed-game response: a build
 * carrying a new adapter invalidates it with no purge. Fail-open -- the admin
 * toolbar renders with ESPN alone if the API cannot answer.
 */
export const SOURCES_TIMEOUT_MS = 10_000;

export async function retrieveGameSources(gameId: string | number, league: League = 'cfb'): Promise<GameSources | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/${gameId}/sources`, {
            // bounded: the pin endpoint (pages/admin/api/source-override.ts) awaits this before
            // writing, so a stalled processor must become an error, not a hung admin request
            signal: AbortSignal.timeout(SOURCES_TIMEOUT_MS),
            headers: {
                "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`,
                "Referer": "gameonpaper.com",
                ...apiHeaders(GOP_ORIGIN_KEY),
            },
            cf: {
                cacheEverything: true,
                cacheTtlByStatus: { "200-299": 3600, 404: 1, "500-599": 0 },
                // Per GAME, not per league: the body echoes `game_id`, so a
                // league-wide key served /cfb/1/sources for /cfb/2/sources.
                // See the route's docstring -- the echo is kept for the id-map
                // follow-up, which makes the body vary per game for real.
                cacheKey: `${PYTHON_HTTP_URL}/${league}/${gameId}/sources?v=${PROCESSOR_VERSION}`,
            }
        });
        const body: GameSources = JSON.parse(await req.text());
        return Array.isArray(body?.sources) && body.sources.length ? body : null;
    } catch (e) {
        console.error(`ERROR while listing sources for ${league} ${gameId}: ${e}`);
        return null;
    }
}

/** What a card draws from the page's processed game: the plays' win-probability track and the Paper Index. */
export interface CardPage { plays: Record<string, unknown>[], paperIndex?: { homeShare: number }, state: CardState }
const CARD_PLAY_KEYS = ['scrimmage_play', 'winProbability', 'period', 'pos_team', 'homeScore', 'awayScore', 'scoringPlay'];

/** A processed game slimmed to what a card reads (copies: the page may mutate its plays while rendering). */
export function cardPage(game: ProcessedGame): CardPage {
    const homeShare = (game as any).paperIndex?.homeShare;
    return {
        plays: game.plays.map((p) => Object.fromEntries(CARD_PLAY_KEYS.filter((k) => k in p).map((k) => [k, (p as any)[k]]))),
        paperIndex: typeof homeShare === 'number' ? { homeShare } : undefined,
        state: cardState(game.header.competitions[0].status),
    };
}

/**
 * The game page's own processed game, slimmed to what a card reads, or null when the API has
 * none. It is the page's `/process` request (same path, same cache entry, same TTL), so a card
 * costs the API drawing only: the play-by-play pipeline runs once per page cache window, for the
 * page, and never again for a card. `state` is the state that payload was processed in.
 */
export async function retrieveCardPage(gameId: string | number, league: League, cacheTTL: number, source?: string, fallbackOnRetired = false, live = false): Promise<CardPage | null> {
    try {
        const got = await requestProcessLive(gameId, cacheTTL, league, source, fallbackOnRetired, 1, live);
        const page = cardPage(JSON.parse(got.text));
        if (page.plays.length) await got.keep(); // never shared without plays: the game page refuses one (parsePlays)
        return page;
    } catch (e) {
        console.error(`ERROR while fetching the processed game for a share card, ${league} ${gameId}: ${e}`);
        return null;
    }
}

/**
 * A game's share card from the API (python/share_card.py) as PNG bytes, or null when
 * the API cannot render one. `pregame` is GOP's projection: home-relative margin and the
 * home side's win probability. A pregame card is the API's GET, cached at the edge for as
 * long as the card may be (CARD_MAX_AGE), keyed per deploy, state, variant and projection,
 * so a new renderer redraws every card. A played game's card is a POST carrying `page` (the
 * plays the game page already processed, retrieveCardPage), which has no edge cache of its
 * own: the route keeps it in KV and its `cache.set` for CARD_MAX_AGE, both per deploy
 * (routes/shareCard.ts).
 */
export async function retrieveShareCard(gameId: string | number, league: League, state: CardState, variant: CardVariant, pregame?: { margin: number, homeWinProb: number | null }, logos?: { home: string, away: string }, page?: CardPage | null): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    const query = new URLSearchParams({ state, variant });
    if (pregame) {
        query.set('proj_margin', String(pregame.margin));
        if (pregame.homeWinProb != null) query.set('proj_wp', String(pregame.homeWinProb));
    }
    // each side's art (shareTags cardLogoUrl), in the cache key too: PROCESSOR_VERSION does not move with an
    // Astro-only deploy that changes a team's art
    const art = new URLSearchParams(logos ? { home_logo: logos.home, away_logo: logos.away } : {});
    const url = `${PYTHON_HTTP_URL}/${league}/${gameId}/card.png?${query}${logos ? `&${art}` : ''}`;
    const auth = { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", ...apiHeaders(GOP_ORIGIN_KEY) };
    try {
        let req: Response;
        if (state === 'pre') {
            req = await wrappedFetch(url, {
                headers: auth,
                cf: {
                    cacheEverything: true,
                    cacheTtlByStatus: { "200-299": CARD_MAX_AGE[state], 404: 1, "500-599": 0 },
                    cacheKey: `${PYTHON_HTTP_URL}/${league}/${gameId}/card.png?${query}${logos ? `&${art}` : ''}&v=${PROCESSOR_VERSION}`,
                }
            });
        } else {
            req = await wrappedFetch(url, {
                method: 'POST',
                headers: { ...auth, "Content-Type": "application/json" },
                body: JSON.stringify(page ? { plays: page.plays, paperIndex: page.paperIndex } : {}),
            });
        }
        if (!req.ok) {
            console.error(`ERROR share card ${league} ${gameId} ${query}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} ${gameId}: ${e}`);
        return null;
    }
}

/**
 * 'bball-share-card' (preview): a basketball game's card from the API (python/share_card.py render_basketball) as PNG
 * bytes, or null when the API cannot draw one. Always a POST of `body`, built from the game the page renders
 * (basketball/shareCard.ts), so a card costs drawing and never a play-by-play run; the route keeps it (routes/basketball/shareCard.ts).
 */
const BASKETBALL_CARD_TIMEOUT_MS = 15000;
export async function retrieveBasketballShareCard(gameId: string | number, league: League, state: 'live' | 'final', body: unknown, variant: 'full' | 'spoilerfree' = 'full'): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/${gameId}/card.png?state=${state}&variant=${variant}`, {
            method: 'POST',
            headers: { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", "Content-Type": "application/json", ...apiHeaders(GOP_ORIGIN_KEY) },
            body: JSON.stringify(body),
            // drawing takes about a second: a stalled API becomes the route's handled 502, not a hung crawler fetch
            signal: AbortSignal.timeout(BASKETBALL_CARD_TIMEOUT_MS),
        });
        if (!req.ok) {
            console.error(`ERROR share card ${league} ${gameId} ${state}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} ${gameId}: ${e}`);
        return null;
    }
}

/**
 * 'bball-series' + 'bball-share-card' (preview): a playoff series' card (python/share_card.py render_basketball_series)
 * as PNG bytes, from the strings the Worker formats (basketball/seriesCard.ts); null when the API is unreachable.
 */
export async function retrieveBasketballSeriesCard(league: League, seriesId: string, variant: 'full' | 'spoilerfree', body: unknown): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/series/${seriesId}/card.png?variant=${variant}`, {
            method: 'POST',
            headers: { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", "Content-Type": "application/json", ...apiHeaders(GOP_ORIGIN_KEY) },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(BASKETBALL_CARD_TIMEOUT_MS),
        });
        if (!req.ok) {
            console.error(`ERROR share card ${league} series ${seriesId}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} series ${seriesId}: ${e}`);
        return null;
    }
}

/**
 * 'bball-share-card' (preview), G-R5: a basketball player's or team's card (python/share_card.py render_basketball_stats) as PNG
 * bytes, or null when the API cannot draw one. A POST of the strings the card draws (basketball/statCard.ts), so the API reads nothing.
 */
export async function retrieveBasketballStatCard(league: League, kind: 'players' | 'team', id: number, body: unknown): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/${kind}/${id}/card.png`, {
            method: 'POST',
            headers: { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", "Content-Type": "application/json", ...apiHeaders(GOP_ORIGIN_KEY) },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(BASKETBALL_CARD_TIMEOUT_MS),
        });
        if (!req.ok) {
            console.error(`ERROR share card ${league} ${kind} ${id}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} ${kind} ${id}: ${e}`);
        return null;
    }
}

/** A processor answer that was not a 2xx (or never arrived): `status` is the HTTP status, 504 for a timeout. */
export class ProcessorError extends Error {
    /** `noRetry`: the processor's X-GOP-No-Retry, on a 503 whose cause it has already retried (an ESPN fetch failure) */
    constructor(public status: number, message: string, public noRetry = false) {
        super(message);
        this.name = 'ProcessorError';
    }
}

/** The processor's payload had no plays. The caller decides what that means (routes/game.ts: before kickoff, the pregame page). */
export class NoPlaysError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'NoPlaysError';
    }
}

/**
 * GET `${PYTHON_HTTP_URL}/${path}[?query]` with the processor's auth and the Workers cache block;
 * returns the body text. `query` is a bare query string (no `?`); the cache key carries it after
 * the deploy version (`?v=...&query`), never a second `?`. A non-2xx answer throws `ProcessorError`;
 * `timeoutMs` (the NBA path only) aborts a slow fetch as `ProcessorError(504)`.
 */
// The processor answers 503 `busy` when the worker that took the request is already running one
// /process (python/app.py one_heavy_at_a_time). Another worker is usually idle, so try again; when
// every worker is busy, the backoff (0.5, 1, 2, 4 s: 7.5 s in all) waits here, in the Worker, where
// waiting costs the processor nothing, instead of answering a peak with an error page at once.
// The same retry covers nginx's queue-full 503 (the #734 pool bound). An ESPN fetch failure is a 503 too (football and
// basketball AssetFetchError), but sdv-py has already retried ESPN, so it carries X-GOP-No-Retry and is not asked again:
// each retry would hold a heavy worker for up to a minute of ESPN retries during an outage.
const BUSY_RETRIES = 4;
const BUSY_DELAY_MS = 500;

/** `live`: a live game's read for the shared copy, which the processor counts against its live cap (X-GOP-Live) */
export async function requestProcessor(path: string, cacheTTL: number, query = '', timeoutMs?: number, notFoundTtl = 1, live = false): Promise<string> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await requestProcessorOnce(path, cacheTTL, query, timeoutMs, notFoundTtl, live);
        } catch (e) {
            if (!(e instanceof ProcessorError) || e.status !== 503 || e.noRetry || attempt >= BUSY_RETRIES) throw e;
            await new Promise((r) => setTimeout(r, BUSY_DELAY_MS * 2 ** attempt));
        }
    }
}

async function requestProcessorOnce(path: string, cacheTTL: number, query: string, timeoutMs: number | undefined, notFoundTtl: number, live: boolean): Promise<string> {
    if (!PYTHON_HTTP_TOKEN) {
        throw Error("PYTHON_HTTP_TOKEN not set, can not fire request")
    }
    const encodedToken = btoa(PYTHON_HTTP_TOKEN);
    let req: Response, text: string;
    try {
        req = await wrappedFetch(`${PYTHON_HTTP_URL}/${path}${query ? `?${query}` : ''}`, {
            ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
            headers: {
                "Authorization": `Bearer ${encodedToken}`,
                "Referer": "gameonpaper.com",
                // who the call is for, and the origin key; cacheKey below is explicit, so these never split the cache
                ...apiHeaders(GOP_ORIGIN_KEY),
                // python/app.py live_games_capped; only ever sent with 'live-shared-copy' on (resources/liveCopy.ts)
                ...(live ? { "X-GOP-Live": "1" } : {}),
            },
            cf: {
                cacheEverything: true,
                // a 404 can be transient (an ESPN outage, a partial payload at the final whistle:
                // python/app.py), so it is held a second unless the caller knows better: the game page
                // holds one ten minutes for a final days old, against a crawl of dead old games
                // (routes/game.ts). No purge reaches this entry, only a deploy (PROCESSOR_VERSION).
                cacheTtlByStatus: { "200-299": cacheTTL, 404: notFoundTtl, "500-599": 0 },
                // A completed game's API response is cached for a year. Keying it on the
                // processor version means a deploy that changes python/ or picks up a new
                // sportsdataverse-py main invalidates it without any zone purge, and one
                // that changes neither keeps it; the page-side tag purge then re-renders
                // from a fresh API response.
                // the shared live copy's refresh (live, TTL 0: resources/liveCopy.ts) keys apart, so it never reads an entry
                // another read of the game stored; every other key is as it was
                cacheKey: `${PYTHON_HTTP_URL}/${path}?v=${PROCESSOR_VERSION}${query ? `&${query}` : ''}${live && cacheTTL === 0 ? '&live=1' : ''}`,
            }
        })
        text = await req.text();
    } catch (e: any) {
        if (timeoutMs && (e?.name === 'TimeoutError' || e?.name === 'AbortError')) throw new ProcessorError(504, `processor timed out after ${timeoutMs}ms: ${path}`);
        throw e;
    }
    if (!req.ok) throw new ProcessorError(req.status, text.slice(0, 500), req.headers.get('X-GOP-No-Retry') === '1');
    return text;
}

/**
 * `/process` for one game and source. The page and its card both come through here, so they
 * build the same query and share a cache entry. With `fallbackOnRetired` -- the source is a PIN
 * (utils/sourceOverride.ts), not an admin's `?source=` -- a source this deploy no longer serves
 * (the contract pin dropped the adapter: 400 unknown source) falls back to ESPN rather than
 * losing the game for every viewer. An admin's explicit `?source=` never falls back: ESPN's game
 * rendered under that source's label (and compared with ESPN as if it were that source) would
 * be a wrong answer, where the error is a true one.
 */
async function requestProcess(gameId: string | number, cacheTTL: number, league: League, source?: string, fallbackOnRetired = false, notFoundTtl = 1, live = false): Promise<string> {
    const path = `${league}/${gameId}/process`;
    try {
        return await requestProcessor(path, cacheTTL, source ? `source=${encodeURIComponent(source)}` : '', undefined, notFoundTtl, live);
    } catch (e) {
        if (!source || !fallbackOnRetired || !(e instanceof ProcessorError) || e.status !== 400) throw e;
        console.warn(`source ${source} rejected for ${league} ${gameId}; processing from ESPN: ${e.message}`);
        return requestProcessor(path, cacheTTL, '', undefined, notFoundTtl, live);
    }
}

/** a bound on the shared copy's refresh, the length of gunicorn's `timeout` (python/gunicorn.conf.py), well past a live
 * compute: a hung one falls back to the last shared copy (a 504, passing) instead of holding the page. Aborting here does
 * not free the processor's thread. */
export const LIVE_COMPUTE_TIMEOUT_MS = 120_000;

/**
 * requestProcess, through the shared live copy (resources/liveCopy.ts) when 'live-shared-copy' is on and this is a live
 * game's plain read. A `source` read (an admin's ?source= or a pin) keeps its own edge entry, never the shared copy, but
 * still counts against the box's live cap. The shared copy's refresh skips the edge cache (a TTL of 0 for a 2xx, under
 * its own key): a colo's entry up to a TTL old would otherwise be stamped as computed now. With the flag off, requestProcess as is.
 */
async function requestProcessLive(gameId: string | number, cacheTTL: number, league: League, source: string | undefined, fallbackOnRetired: boolean,
    notFoundTtl: number, live: boolean): Promise<LiveRead> {
    const capped = live && liveCopyOn();
    if (!capped || source) return { text: await requestProcess(gameId, cacheTTL, league, source, fallbackOnRetired, notFoundTtl, capped), stale: false, keep: async () => {} };
    return sharedLiveCopy(league, gameId, cacheTTL, PROCESSOR_VERSION,
        (shared) => requestProcessor(`${league}/${gameId}/process`, shared ? 0 : cacheTTL, '', LIVE_COMPUTE_TIMEOUT_MS, notFoundTtl, true));
}

/**
 * A settled final (completed, kicked off two days ago or more: routes/game.ts `isSettledFinal`) never
 * changes, so its processed payload is kept in R2 for good, gzipped, keyed on python/CACHE_GENERATION
 * rather than PROCESSOR_VERSION. The edge cache above is per data centre and evictable, and re-keys on
 * every python/ or sportsdataverse-py change; on 2026-11-16 a crawl from ~4,200 IPs re-processed old
 * games colo by colo. This copy is global and outlives deploys: bump CACHE_GENERATION to re-key it. A bump, or a
 * packs-backfill --stale pass, is followed by purge-game-cache tags=game-completed, run by deploy.yml and
 * packs-backfill.yml themselves: a cached lean page's spans.json is bound to the copy it read ('lean-game-html',
 * routes/gameSpans.ts; CLAUDE.md, Feature flags).
 * ponytail: lives in the PRO_BUCKET under `processed/`; a bucket of its own is a wrangler.jsonc entry.
 */
export const CACHE_GENERATION = cacheGenerationFile.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')) ?? '0';
export const settledKey = (league: League, gameId: string | number) => `processed/g${CACHE_GENERATION}/${league}/${gameId}.json.gz`;
/**
 * the generations before this one, newest first, a fallback only (retrieveProcessedGame); none below 1. Every one,
 * not just the last: a fallback is never written forward, so a final that stopped processing after one bump has
 * only its older copy, and the next bump must not cost it that.
 */
export const previousSettledKeys = (league: League, gameId: string | number): string[] => {
    const n = Number(CACHE_GENERATION);
    if (!Number.isInteger(n)) return [];
    return Array.from({ length: Math.max(0, n - 1) }, (_, i) => `processed/g${n - 1 - i}/${league}/${gameId}.json.gz`);
};

// R2 is a shortcut, never a dependency: a read or write slower than this is abandoned (a read
// falls through to the processor), so a stalled binding cannot hold a page render.
const R2_WAIT_MS = 2000;
const within = <T,>(p: Promise<T>, what: string): Promise<T> => Promise.race([p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} took over ${R2_WAIT_MS} ms`)), R2_WAIT_MS))]);

/** readSettled's answer when R2 failed or timed out, as distinct from null, no copy kept */
const READ_FAILED = Symbol('settled-final read failed');

async function readSettled(key: string): Promise<string | null | typeof READ_FAILED> {
    try {
        return await within((async () => {
            const obj = await (env as any).PRO_BUCKET?.get(key);
            return obj ? await new Response(obj.body.pipeThrough(new DecompressionStream('gzip'))).text() : null;
        })(), 'read');
    } catch (e) {
        console.warn(`settled-final read failed for ${key}: ${e}`);
        return READ_FAILED;
    }
}

/** the gzipped size written, or null when the write failed (the page goes on without it; the builder reports it) */
async function writeSettled(key: string, content: string): Promise<number | null> {
    try {
        return await within((async () => {
            const gz = await new Response(new Blob([content]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
            const bucket = (env as any).PRO_BUCKET;
            if (!bucket) throw new Error('no PRO_BUCKET binding');
            await bucket.put(key, gz, { customMetadata: { processor: PROCESSOR_VERSION } });
            return gz.byteLength;
        })(), 'write');
    } catch (e) {
        console.warn(`settled-final write failed for ${key}: ${e}`);
        return null;
    }
}

/** The leagues whose settled finals keep a processed payload in R2 (the football /process payload; basketball finals render from the Data API). */
export const PACK_LEAGUES = ['cfb', 'nfl'] as const satisfies readonly League[];
export type PackLeague = typeof PACK_LEAGUES[number];

export interface PackResult {
    /**
     * fresh: this processor already wrote the copy; built: processed now and kept; failed: see error (status: the
     * processor's). A dry run answers stale (another processor's copy) or missing instead of building.
     */
    state: 'fresh' | 'built' | 'failed' | 'stale' | 'missing';
    /** the processor version of the copy now in R2, when there is one */
    processor?: string;
    gzipBytes?: number;
    ms: number;
    status?: number;
    error?: string;
}

/**
 * Precompute (pages/admin/api/packs.ts): one settled final's R2 copy, built before a crawler's first visit makes the
 * processor do it on the page's clock. A copy this processor wrote (customMetadata.processor === PROCESSOR_VERSION) is
 * kept unless `force`, which only rewrites R2 from the processor's answer at this version: the edge may still hold that
 * answer (requestProcessor's cacheKey; no purge reaches it), so `force` repairs a bad copy, not an ESPN correction. Any other copy is processed again and replaced in place, so a processor change marks every copy
 * stale and the builder rewrites them, newest season first, while pages keep serving the copy that is there
 * (retrieveProcessedGame reads whatever this generation holds). A CACHE_GENERATION bump stays the hard reset.
 * The caller must only ask for settled finals (the builder's manifest: completed, kicked off two days ago or more,
 * isSettledFinal's rule): a page reads the copy only when ESPN agrees the game is settled.
 */
// ponytail: a CFB /process is 9 s at p50 and 18 s at p95 in prod; past a minute the game is failed and retried next run
const PACK_PROCESS_TIMEOUT_MS = 60_000;
export async function buildSettledPack(league: PackLeague, gameId: string, force = false, dryRun = false): Promise<PackResult> {
    const t0 = Date.now();
    const key = settledKey(league, gameId);
    let processor: string | undefined;
    const bucket = (env as any).PRO_BUCKET;
    // without the binding every copy would read as missing and the processor would run for a write that cannot land
    if (!bucket) return { state: 'failed', error: 'no PRO_BUCKET binding', ms: 0 };
    try {
        const head = await within(Promise.resolve(bucket.head(key)), 'head');
        processor = head?.customMetadata?.processor;
        if (head && !force && processor === PROCESSOR_VERSION) return { state: 'fresh', processor, gzipBytes: head.size, ms: Date.now() - t0 };
        // a status read (the builder's coverage check, the launch gate): what is there, and nothing processed
        if (dryRun) return { state: head ? 'stale' : 'missing', processor, gzipBytes: head?.size, ms: Date.now() - t0 };
    } catch (e) {
        // an unknown copy is not a missing one: building over it would be safe, but a stalled R2 would also fail the write
        return { state: 'failed', processor, error: `r2 head: ${e}`, ms: Date.now() - t0 };
    }
    try {
        // a year at the edge, as a final's page holds it, under the page's own cache entry (same path, no query); the
        // entry is keyed on PROCESSOR_VERSION, so no stale answer. A bound per id: one stalled game fails alone.
        const content = await requestProcessor(`${league}/${gameId}/process`, 60 * 60 * 24 * 365, '', PACK_PROCESS_TIMEOUT_MS);
        const game = parsePlays(gameId, content);
        shapeProcessedGame(game); // kept only if it renders, as retrieveProcessedGame does
        // ESPN's word, by the page's own rule: a game still live, or final under two days, is never kept as settled
        const { isSettledFinal } = await import('../routes/game');
        if (!isSettledFinal((game as any).header?.competitions?.[0] ?? {})) {
            return { state: 'failed', processor, error: 'not a settled final (ESPN: not completed, or under two days)', ms: Date.now() - t0 };
        }
        const gzipBytes = await writeSettled(key, content);
        if (gzipBytes === null) return { state: 'failed', processor, error: 'r2 write failed', ms: Date.now() - t0 };
        return { state: 'built', processor: PROCESSOR_VERSION, gzipBytes, ms: Date.now() - t0 };
    } catch (e: any) {
        return { state: 'failed', processor, status: e instanceof ProcessorError ? e.status : undefined, error: String(e?.message ?? e).slice(0, 200), ms: Date.now() - t0 };
    }
}

function parsePlays(gameId: string | number, content: string): ProcessedGame {
    try {
        const resp: ProcessedGame = JSON.parse(content);
        if (resp.plays.length == 0) {
            throw new NoPlaysError(`Game ID ${gameId} has no PBP`)
        }
        return resp;
    } catch (e: any) {
        console.error(`ERROR while processing game ${gameId} plays: ${e}`)
        if (!(e instanceof NoPlaysError)) {
            console.error(`HTML content: ${content}`)
        }
        throw e;
    }
}
