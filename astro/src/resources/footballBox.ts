import type { EspnPlayerRow, EspnTeamRow } from '../utils/officialBox';
import type { DefenderRow } from '../utils/defenderPlays'

// Football processor output. Keep these row contracts independent of Worker bindings.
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
  /** the plays each defender is credited with, from the play-by-play (utils/defenderPlays.ts) */
  defensive_players?: DefenderRow[]
}

/** Shared usage counters: one row per (team, player) or (team, position group). */
interface ProcessedUsageCounts {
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

interface ProcessedPositionGroupUsage extends ProcessedUsageCounts {
  position_group: string
}

interface ProcessedTackle {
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

interface ProcessedPositionGroupTackle {
  def_pos_team: number
  position_group: string
  tackles: number
  assists: number
  tackle_points: number
  team_tackle_points: number
  tackle_share: number | null
}

interface ProcessedTeamUsage {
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

interface ProcessedDriveScripting {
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

interface ProcessedSTTeam {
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

interface ProcessedDefensiveBoxScore {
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

interface ProcessedDriveBoxScore {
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
  CPOE?: number | null
  /** NFL, only while CPOE is null: CPOE estimated from the play text, a share like CPOE (python/play_text_cpoe.py) */
  CPOE_est?: number
  /** the attempts behind CPOE_est */
  CPOE_est_att?: number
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

interface ProcessedSituationalBoxScore {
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

interface ProcessedTeamBoxScore {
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

interface ProcessedTurnoverBoxScore {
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
