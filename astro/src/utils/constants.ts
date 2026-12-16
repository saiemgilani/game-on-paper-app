import { range } from "./misc";
import { METHOD_NOTES } from "./methodNotes";
import { footballSeason, METRIC_SEASON_RELEASE } from "./season";

/**
 * The football season the site opens on, from the build's date (utils/season.ts footballSeason: the season flips on
 * August 20). The build's date, not the request's: a Worker's module scope has no wall clock, and these constants
 * are read at module scope. The first deploy on or after the flip moves every page to the new season.
 */
declare const __GOP_BUILD_TIME__: string | undefined;
// astro.config.mjs defines it for the build and vitest.config.ts pins it; only a dev server falls back to the clock
if (typeof __GOP_BUILD_TIME__ !== 'string' && import.meta.env.PROD) throw new Error('__GOP_BUILD_TIME__ is not defined: see astro.config.mjs');
const BUILD_DATE = new Date(typeof __GOP_BUILD_TIME__ === 'string' ? __GOP_BUILD_TIME__ : Date.now());
export const CURRENT_YEAR = footballSeason(BUILD_DATE);
export const LAST_YEAR = CURRENT_YEAR - 1;

/** The season the metrics pages open on: the last full season until the new one's release (utils/season.ts
 * METRIC_SEASON_RELEASE), then the new one. */
export const METRIC_YEAR = footballSeason(BUILD_DATE, METRIC_SEASON_RELEASE);
/** A season still being played is ranked against its own percentile ladder from this regular-season week on (`percentileSeason`). */
export const MIN_PERCENTILE_WEEK = 4;

export const AVAILABLE_SEASONS = range(2004, CURRENT_YEAR);
export const ALPHABET = ["A","B","C","D","E","F","G","H","I","J","K","L","M","N","O","P","Q","R","S","T","U","V","W","X","Y","Z"];
export const MEME_LIST = [61];
// a coach career names a college team by its school alone (ACC-2026-0381), an older row by its display name
export const MEME_STRING_LIST = ["Georgia Bulldogs", "Georgia"];
export const FBS_CONFERENCES = ['1','4','5','8','9','12','15','17','37','151','80', '18'];
export const NETWORK_MAPPINGS: Record<string, string> = {
    "FOX" : 'https://www.foxsports.com/live',
    "FS1" : 'https://www.foxsports.com/live/fs1',
    "FS2" : 'https://www.foxsports.com/live/fs2',
    "BTN" : 'https://www.foxsports.com/live/btn',
    "NBC" : 'https://www.nbcsports.com/live',
    "Peacock" : 'https://www.peacocktv.com',
    "CBSSN" : 'https://www.cbssports.com/cbs-sports-network/',
    "CBS" : 'https://www.cbssports.com/live/',
    'PAC12' : 'https://pac-12.com/live',
    'NFL NET' : 'https://www.nfl.com/network/watch/nfl-network-live',
    'NFL Net' : 'https://www.nfl.com/network/watch/nfl-network-live',
    'CW NETWORK' : "https://www.cwtv.com/sports/",
    "CW" : "https://www.cwtv.com/sports/",
    "THE CW NETWORK" : "https://www.cwtv.com/sports/",
    "The CW Network" : "https://www.cwtv.com/sports/",
    "MWSN": "https://themw.com/watch/",
    "MWN": "https://themw.com/watch/",
    "MW+": "https://watch.themw.com",
    "MWN App": "https://themw.com/watch/",
    "truTV": "https://www.trutv.com/watchtrutv",
    "TNT": "https://www.tntdrama.com/watchtnt",
    "USA Net": "https://www.usanetwork.com/sports",
    "Scripps Sports": "https://scrippssportsnetwork.com/",
    "FloSports": "https://www.flocollege.com/sports/12787066-football",
    "MEAC Network": "https://watch.meacsports.com",
    "Midco Sports Plus": "https://www.midcosportsplus.com",
    "Midco Sports Net": "https://sports.midco.com",
    "NEC Front Row": "https://necfrontrow.com/schedule",
    "SWAC TV": "https://tv.swac.org",
    "MNMT": "https://www.monumentalsportsnetwork.com",
    "CIAA Network": "https://theciaasn.com",
    "HBCU GO": "https://hbcugo.tv/",
    "HBCU Go": "https://hbcugo.tv/",
    "UCONN+": "https://uconnhuskies.com/watch/",
    "UConn+": "https://uconnhuskies.com/watch/",
    "Netflix": "https://www.netflix.com/search?q=nfl%20on%20christmas&suggestionId=Collection%3A81926081",
    "Prime Video": "https://www.amazon.com/gp/video/storefront/ref=atv_me_pvs_c_7sjRqq_2_1?contentType=merch&contentId=tnf&merchId=tnf"
};

export function isESPNNetwork(networkName?: string | null): boolean {
    if (!networkName) {
        return false;
    }
    
    return (
        networkName.includes('ESPN') 
        || networkName.includes('LHN')
        || networkName.includes('Longhorn Network')
        || networkName.includes('ACCN')
        || networkName.includes('ACC Extra')
        || networkName.includes('ACC Network')
        || networkName.includes('SEC Network')
        || networkName.includes('SECN')
        || networkName.includes('BIG12')
        || networkName.includes('ABC')
    )
}

export const GAME_QUARANTINE_LIST = [
    "401411157",
    "401403861",
    "401628329",
    "401634301",
    "401634212",
    "401628398"
]

export const SPECIAL_IMAGES: { [teamId: string]: string} = {
    "61": "/assets/img/ennui-uga.png",
    "59": "/assets/img/gt-old-gold.png"
    // "2390": "/assets/img/upside-down-u.png",
};
export const SPECIAL_IMAGES_DARK: { [teamId: string]: string} = {
    "59": "/assets/img/gt-old-gold-dark.png"
    // "2390": "/assets/img/upside-down-u.png",
};

export const PLAYER_METRIC_CATEGORIES: Record<string, Record<string, string>> = {
    "passing": {
        "statistics.dropbacks": "Dropbacks",
        "statistics.sackAdjustedYards": "Sack-Adj Yds",
        "advanced.totalEPA": "EPA",
        "statistics.yardsPerDropback": "Yards/DB",
        "advanced.epaPerPlay": "EPA/DB",
        "advanced.successRate": "Pass SR%",
    }, 
    "rushing": {
        "statistics.plays": "Carries",
        "statistics.yards": "Yards",
        "advanced.totalEPA": "EPA",
        "statistics.yardsPerPlay": "Yards/Rush",
        "advanced.epaPerPlay": "EPA/Rush",
        "advanced.successRate": "Rush SR%",
    }, 
    "receiving": {
        "statistics.catches": "Catches",
        "statistics.targets": "Targets",
        "statistics.catchPct": "Catch %",
        "statistics.yards": "Yards",
        "advanced.totalEPA": "EPA",
        "statistics.yardsPerPlay": "Yards/Tgt",
        "advanced.epaPerPlay": "EPA/Tgt",
        "advanced.successRate": "Rec SR%",
    }
};

export const PLAYER_METRIC_FORMATTING_VALUES: Record<string, Record<string, number[]>> = {
    "passing": {
        "statistics.games": [1,2,0],
        "statistics.dropbacks": [1,2,0], // multiplier, power10, fixed
        "statistics.sackAdjustedYards": [1,2,1],
        "advanced.totalEPA": [1,2,2],
        "statistics.yardsPerDropback": [1,2,2],
        "advanced.epaPerPlay": [1,2,2],
        "advanced.successRate": [100,2,1],
    }, 
    "rushing": {
        "statistics.games": [1,2,0],
        "statistics.plays": [1,2,0],
        "statistics.yards": [1,2,1],
        "advanced.totalEPA": [1,2,2],
        "statistics.yardsPerPlay": [1,2,2],
        "advanced.epaPerPlay": [1,2,2],
        "advanced.successRate": [100,2,1],
    }, 
    "receiving": {
        "statistics.games": [1,2,0],
        "statistics.catches": [1,2,0],
        "statistics.targets": [1,2,0],
        "statistics.catchPct": [100,2,1],
        "statistics.yards": [1,2,1],
        "advanced.totalEPA": [1,2,2],
        "statistics.yardsPerPlay": [1,2,2],
        "advanced.epaPerPlay": [1,2,2],
        "advanced.successRate": [100,2,1],
    }
};

export const TEAM_METRIC_CATEGORIES: Record<string, Record<string, string>> = {
    "differential": {
        "overall.adjEpaPerPlay": "Adj EPA/Play",
        "overall.epaPerPlay": "EPA/Play",
        "overall.yardsPerPlay": "Yards/Play",
        "overall.successRate": "SR%",
    }, 
    "offensive": {
        "overall.adjEpaPerPlay": "Adj EPA/Play",
        "overall.epaPerPlay": "EPA/Play",
        "overall.yardsPerPlay": "Yards/Play",
        "overall.successRate": "SR%",

        "passing.epaPerPlay": "EPA/DB",
        "passing.yardsPerPlay": "Yards/DB",
        "passing.successRate": "Pass SR%",

        "rushing.epaPerPlay": "EPA/Rush",
        "rushing.yardsPerPlay": "Yards/Rush",
        "rushing.successRate": "Rush SR%",

        "overall.havocRate": "Havoc %"
    }, 
    "defensive": {
        "overall.adjEpaPerPlay": "Adj EPA/Play",
        "overall.epaPerPlay": "EPA/Play",
        "overall.yardsPerPlay": "Yards/Play",
        "overall.successRate": "SR%",

        "passing.epaPerPlay": "EPA/DB",
        "passing.yardsPerPlay": "Yards/DB",
        "passing.successRate": "Pass SR%",

        "rushing.epaPerPlay": "EPA/Rush",
        "rushing.yardsPerPlay": "Yards/Rush",
        "rushing.successRate": "Rush SR%",

        "overall.havocRate": "Havoc %"
    }
};

export const TEAM_METRIC_FORMATTING_VALUES: Record<string, Record<string, number[]>> = {
    "differential": {
        "overall.adjEpaPerPlay": [1,2,2],
        "overall.epaPerPlay": [1,2,2],
        "overall.yardsPerPlay": [1,2,2],
        "overall.successRate": [100,2,1],
    }, 
    "offensive": {
        "overall.adjEpaPerPlay": [1,2,2],
        "overall.epaPerPlay": [1,2,2],
        "overall.yardsPerPlay": [1,2,2],
        "overall.successRate": [100,2,1],  

        "passing.epaPerPlay": [1,2,2],
        "passing.yardsPerPlay": [1,2,2],
        "passing.successRate": [100,2,1], 

        "rushing.epaPerPlay": [1,2,2],
        "rushing.yardsPerPlay": [1,2,2],
        "rushing.successRate": [100,2,1], 

        "overall.havocRate": [100,2,1], 
    }, 
    "defensive": {
        "overall.adjEpaPerPlay": [1,2,2],
        "overall.epaPerPlay": [1,2,2],
        "overall.yardsPerPlay": [1,2,2],
        "overall.successRate": [100,2,1],  

        "passing.epaPerPlay": [1,2,2],
        "passing.yardsPerPlay": [1,2,2],
        "passing.successRate": [100,2,1], 

        "rushing.epaPerPlay": [1,2,2],
        "rushing.yardsPerPlay": [1,2,2],
        "rushing.successRate": [100,2,1], 

        "overall.havocRate": [100,2,1], 
    }
};

export const TEAM_METRIC_HOVER_TEXT: Record<string, Record<string, string>> = {
    "differential": {
        "overall.adjEpaPerPlay": METHOD_NOTES.adjusted,
    }, 
    "offensive": {
        "overall.adjEpaPerPlay": METHOD_NOTES.adjusted,
        "passing.epaPerPlay": "DB: Dropbacks, includes pass attempts and sacks.",
        "passing.yardsPerPlay": "DB: Dropbacks, includes pass attempts and sacks.",
    }, 
    "defensive": {
        "overall.adjEpaPerPlay": METHOD_NOTES.adjusted,
        "passing.epaPerPlay": "DB: Dropbacks, includes pass attempts and sacks.",
        "passing.yardsPerPlay": "DB: Dropbacks, includes pass attempts and sacks.",
    }
};


export const METRIC_KEY_TITLE_MAPPING: Record<string, string> = {
    "EPA_plays" : "Total Plays",
    "scrimmage_plays" : "Scrimmage Plays",
    "EPA_overall_total" : "Total EPA",
    "EPA_overall_off" : "&emsp;&emsp;EPA",
    "EPA_overall_offense" : "&emsp;&emsp;Offensive EPA",
    "EPA_passing_overall" : "&emsp;&emsp;EPA",
    "EPA_rushing_overall" : "&emsp;&emsp;EPA",
    "EPA_per_play" : "&emsp;&emsp;EPA/Play",
    "EPA_passing_per_play" : "&emsp;&emsp;EPA/Play",
    "EPA_rushing_per_play" : "&emsp;&emsp;EPA/Play",
    "rushes" : "Rushes",
    "rushing_power" : "&emsp;&emsp;Power Run Attempts (Down &#8805; 3, Distance &#8804; 2)",
    "rushing_power_success" : "&emsp;&emsp;Successful Power Runs (Rate)",
    "rushing_stuff" : "&emsp;&emsp;Stuffed Runs (Yds Gained &#8804; 0)",
    "rushing_stopped" : "&emsp;&emsp;Stopped Runs (Yds Gained &#8804; 2)",
    "rushing_opportunity" : "&emsp;&emsp;Opportunity Runs (Yds Gained &#8805; 4)",
    "rushing_highlight" : "&emsp;&emsp;Highlight Runs (Yds Gained &#8805; 8)",
    "havoc_total" : "Havoc Plays Created",
    "havoc_total_pass" : "&emsp;&emsp;Passing",
    "havoc_total_rush" : "&emsp;&emsp;Rushing",
    "EPA_penalty": "&emsp;&emsp;Penalty EPA",
    "special_teams_plays" : "Total Plays",
    "EPA_sp" : "Total EPA",
    "EPA_special_teams" : "&emsp;&emsp;Special Teams EPA",
    "EPA_fg" : "&emsp;&emsp;Field Goal EPA",
    "EPA_punt" : "&emsp;&emsp;Punting EPA",
    "EPA_kickoff" : "&emsp;&emsp;Kickoff Return EPA",
    "TFL" : "TFLs Generated",
    "TFL_pass" : "&emsp;&emsp;Passing",
    "TFL_rush" : "&emsp;&emsp;Rushing",
    "EPA_success" : "Successful Plays (EPA > 0)",
    "EPA_success_pass" : "&emsp;&emsp;When Passing",
    "EPA_success_rush" : "&emsp;&emsp;When Rushing",
    "EPA_success_standard_down" : "&emsp;&emsp;On Standard Downs",
    "EPA_success_passing_down": "&emsp;&emsp;On Passing Downs",
    "EPA_success_early_down": "&emsp;&emsp;On Early Downs",
    "EPA_success_early_down_pass": "&emsp;&emsp;Successful Passes (Rate)",
    "EPA_success_early_down_rush": "&emsp;&emsp;Successful Rushes (Rate)",
    "early_downs": "Early Downs",
    "early_down_pass": "&emsp;&emsp;Passes",
    "early_down_rush": "&emsp;&emsp;Rushes",
    "EPA_success_late_down": "&emsp;&emsp;On Late Downs",
    "EPA_success_late_down_pass": "&emsp;&emsp;Successful Passes (Rate)",
    "EPA_success_late_down_rush": "&emsp;&emsp;Successful Rushes (Rate)",
    "late_downs": "Late Downs",
    "late_down_pass": "&emsp;&emsp;Passes",
    "late_down_rush": "&emsp;&emsp;Rushes",
    "EPA_explosive" : "Explosive Plays",
    "EPA_explosive_passing" : "&emsp;&emsp;When Passing (EPA > 2.4)",
    "EPA_explosive_rushing" : "&emsp;&emsp;When Rushing (EPA > 1.8)",
    "scoring_opps_opportunities" : "Scoring Opps",
    "scoring_opps_points" : "&emsp;&emsp;Total Points",
    "scoring_opps_pts_per_opp" : "&emsp;&emsp;Points per Opp",
    "field_pos_avg_start" : "Avg Starting FP",
    "field_pos_avg_starting_predicted_pts" : "&emsp;&emsp;Predicted Points",
    "sacks" : "Sacks Generated",
    "turnovers" : "Turnovers",
    "expected_turnovers" : "Expected Turnovers",
    "turnover_margin" : "Turnover Margin",
    "expected_turnover_margin" : "Expected Turnover Margin",
    "turnover_luck" : "Turnover Luck (pts)",
    "pass_breakups" : "Pass Breakups",
    "INT" : "&emsp;&emsp;Interceptions",
    "Int" : "&emsp;&emsp;Interceptions",
    "def_int" : "Interceptions",
    "fumbles" : "Fumbles Forced",
    "total_fumbles" : "&emsp;&emsp;Fumbles",
    "fumbles_lost" : "&emsp;&emsp;Fumbles Lost",
    "fumbles_recovered" : "&emsp;&emsp;Fumbles Recovered",
    "middle_8": "\"Middle 8\" Plays",
    "middle_8_pass": "&emsp;&emsp;Passes",
    "middle_8_rush": "&emsp;&emsp;Rushes",
    "EPA_middle_8": "&emsp;&emsp;EPA",
    "EPA_middle_8_success": "&emsp;&emsp;During \"Middle 8\"",
    "EPA_middle_8_success_pass": "&emsp;&emsp;Successful Passes (Rate)",
    "EPA_middle_8_success_rush": "&emsp;&emsp;Successful Rushes (Rate)",
    "EPA_middle_8_per_play" : "&emsp;&emsp;EPA/play",
    "EPA_early_down" : "&emsp;&emsp;EPA",
    "EPA_early_down_per_play" : "&emsp;&emsp;EPA/Play",
    "EPA_late_down" : "&emsp;&emsp;EPA",
    "EPA_late_down_per_play" : "&emsp;&emsp;EPA/Play",
    "late_down_avg_distance" : "&emsp;&emsp;Avg Distance",
    "first_downs_created" : "First Downs Created",
    "early_down_first_down" : "&emsp;&emsp;First Downs Created",
    "passes" : "Passes",
    "drives" : "Total",
    "drive_total_gained_yards_rate" : "Available Yards %",
    "yards_per_drive" : "Yards/Drive",
    "plays_per_drive" : "Plays/Drive",
    "avg_field_position": "Avg Starting Field Position",
    "avg_start_ep": "&emsp;&emsp;Expected Points",
    "rushing_highlight_yards": "<a href=\"https://www.footballstudyhall.com/2018/2/2/16963820/college-football-advanced-stats-glossary\">Highlight Yards</a>",
    "rushing_highlight_yards_per_opp": "&emsp;&emsp;Per Rush Opportunity",
    "line_yards": "<a href=\"https://www.footballstudyhall.com/2018/2/2/16963820/college-football-advanced-stats-glossary\">OL Line Yards</a>",
    "line_yards_per_carry": "&emsp;&emsp;Per Carry",
    "yards_per_rush": "&emsp;&emsp;Yards/Play",
    "yards_per_pass": "&emsp;&emsp;Yards/Play",
    "yards_per_play": "&emsp;&emsp;Yards/Play",
    "off_yards" : "&emsp;&emsp;Yards",
    "rush_yards" : "&emsp;&emsp;Yards",
    "pass_yards" : "&emsp;&emsp;Yards",
    "total_yards":  "Total Yards",
    "total_off_yards" : "&emsp;&emsp;Offensive Yards",
    "total_sp_yards":"&emsp;&emsp;Special Teams Yards",
    "total_pen_yards":"&emsp;&emsp;Penalty Yards",
    "EPA_misc" : "&emsp;&emsp;Non-Scrimmage/Misc EPA",
    "open_field_yards" : "Open-Field Yards",
    "second_level_yards" : "Second-Level Yards",
    "drive_stopped_rate" : "<a href=\"https://theathletic.com/2419632/2021/03/02/college-football-defense-rankings-stop-rate/\">Stop Rate</a>",
    "EPA_non_explosive" : "EPA w/o Explosive Plays",
    "EPA_non_explosive_per_play" : "&emsp;&emsp;EPA/Play",
    "EPA_non_explosive_passing" : "&emsp;&emsp;When Passing",
    "EPA_non_explosive_passing_per_play" : "&emsp;&emsp;&emsp;&emsp;EPA/Play",
    "EPA_non_explosive_rushing" : "&emsp;&emsp;When Rushing",
    "EPA_non_explosive_rushing_per_play" : "&emsp;&emsp;&emsp;&emsp;EPA/Play",

    "third_down_opportunities": "3rd Downs",
    "third_down_conversions" : "&emsp;&emsp;Conversions",
    "third_down_expected" : "&emsp;&emsp;Expected",

    "rz_trips": "Red Zone Trips",
    "rz_touchdown_rate": "&emsp;&emsp;TD Rate",
    "rz_points_per_trip": "&emsp;&emsp;Pts/Trip",
    "rz_success_rate": "&emsp;&emsp;Success Rate",
    "rz_epa_per_play": "&emsp;&emsp;EPA/Play",

    "so_trips": "<abbr title=\"Drives with a snap inside the opponent's 40\">Scoring Opportunities</abbr>",
    "so_touchdown_rate": "&emsp;&emsp;TD Rate",
    "so_points_per_trip": "&emsp;&emsp;Pts/Trip",
    "so_success_rate": "&emsp;&emsp;Success Rate",
    "so_epa_per_play": "&emsp;&emsp;EPA/Play",

    "fg_attempts": "FG Make %",
    "kickoff_touchback_rate": "Kickoff Touchback %",
    "punt_net_avg": "Net Punt Distance (yds)",
    "kick_return_avg": "Avg Kick Return (yds)",
    "kickoff_return_avg_allowed": "Avg Kick Return Allowed (yds)",
    "punt_blocks_by": "Punt Blocks",
    "fg_blocks_by": "FG Blocks",

    "scripted.drives": "Scripted Drives",
    "scripted.epa_per_play": "&emsp;&emsp;EPA/Play",
    "scripted.points_per_drive": "&emsp;&emsp;Pts/Drive",
    "scripted.success_rate": "&emsp;&emsp;Success Rate",

    "non_scripted.drives": "Unscripted Drives",
    "non_scripted.epa_per_play": "&emsp;&emsp;EPA/Play",
    "non_scripted.points_per_drive": "&emsp;&emsp;Pts/Drive",
    "non_scripted.success_rate": "&emsp;&emsp;Success Rate",
};

export const TURNOVER_VEC: string[] = [
    "Blocked Field Goal",
    "Blocked Field Goal Touchdown",
    "Blocked Punt",
    "Blocked Punt Touchdown",
    "Field Goal Missed",
    "Missed Field Goal Return",
    "Missed Field Goal Return Touchdown",
    "Fumble Recovery (Opponent)",
    "Fumble Recovery (Opponent) Touchdown",
    "Fumble Return Touchdown",
    "Defensive 2pt Conversion",
    "Interception",
    "Interception Return",
    "Interception Return Touchdown",
    "Pass Interception Return",
    "Pass Interception Return Touchdown",
    "Kickoff Team Fumble Recovery",
    "Kickoff Team Fumble Recovery Touchdown",
    "Punt Touchdown",
    "Punt Return Touchdown",
    "Sack Touchdown",
    "Uncategorized Touchdown"
]

export const BOX_SCORE_NON_RATE_DECIMAL_COLUMNS: string[] = ["so_points_per_trip", "rz_points_per_trip", "so_epa_per_play","rz_epa_per_play","punt_net_avg", "kick_return_avg", "kickoff_return_avg_allowed", "expected_turnovers","expected_turnover_margin","turnover_luck","EPA_middle_8_per_play","EPA_middle_8","EPA_middle_8_per_play","EPA_middle_8","EPA_early_down_per_play","EPA_early_down","EPA_sp","EPA_special_teams","EPA_kickoff","EPA_punt","EPA_fg","EPA_overall_off", "EPA_overall_offense","EPA_per_play","EPA_passing_overall","EPA_passing_per_play", "EPA_rushing_overall","EPA_rushing_per_play","points_per_drive","yards_per_drive","plays_per_drive","avg_field_position","rushing_highlight_yards_per_opp","line_yards_per_carry","yards_per_rush","yards_per_pass","yards_per_play","drive_stopped_rate","EPA_non_explosive","EPA_non_explosive_passing","EPA_non_explosive_rushing","EPA_non_explosive_per_play","EPA_non_explosive_passing_per_play","EPA_non_explosive_rushing_per_play", "EPA_late_down_per_play", "EPA_late_down", "late_down_avg_distance", "EPA_overall_total", "EPA_penalty"];
export const BOX_SCORE_NON_RATE_COLUMNS: string[] = ["third_down_opportunities", "so_trips", "rz_trips", "punt_blocks_by", "fg_blocks_by", "EPA_plays","scrimmage_plays","expected_turnover_margin","turnover_margin","turnovers","expected_turnovers","turnover_luck","early_downs","late_downs","fumbles","INT","PD","pass_breakups","middle_8","EPA_middle_8_per_play","EPA_middle_8","EPA_early_down_per_play","EPA_early_down","fumbles_lost","fumbles_recovered","Int","TFL","TFL_pass","TFL_rush","total_fumbles","def_int","points_per_drive","drives","points_per_drive","yards_per_drive","plays_per_drive","drive_total_gained_yards_rate","avg_field_position","rushing_highlight_yards","line_yards","yards_per_rush","yards_per_pass","yards_per_play","off_yards","pass_yards","rush_yards","EPA_overall_offense","EPA_penalty","EPA_overall_total","second_level_yards","open_field_yards","drive_stopped_rate","EPA_non_explosive","EPA_non_explosive_passing","EPA_non_explosive_rushing","EPA_non_explosive_per_play","EPA_non_explosive_passing_per_play","EPA_non_explosive_rushing_per_play"]; 
export const BOX_SCORE_NON_RATE_PERCENT_COLUMNS: string[] = ["drive_total_gained_yards_rate","drive_stopped_rate","EPA_success_rate_third","EPA_success_rate_rz", "kickoff_touchback_rate"];



export const SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS = [
    "team_id",
    "pos_team",
    "division",
    "conference",
    "season",
    "plays_off",
    "playsgame_off",
    "passrate_off",
    "rushrate_off",
    "havoc_off",
    "explosive_off",
    "TEPA_off",
    "EPAplay_off",
    "EPAdrive_off",
    "EPAgame_off",
    "yards_off",
    "yardsplay_off",
    "yardsgame_off",
    "play_stuffed_off",
    "drives_off",
    "drivesgame_off",
    "pts_per_opp_off",
    "turnovers_off",
    "yardsdrive_off",
    "playsdrive_off",
    "success_off",
    "red_zone_success_off",
    "third_down_success_off",
    "third_down_distance_off",
    "late_down_success_off",
    "early_down_EPA_off",
    "start_position_off",
    "nonExplosiveEpaPerPlay_off",
    "line_yards_off",
    "opportunity_rate_off",
    "playsgame_off_rank",
    "TEPA_off_rank",
    "EPAgame_off_rank",
    "EPAplay_off_rank",
    "EPAdrive_off_rank",
    "early_down_EPA_off_rank",
    "success_off_rank",
    "yards_off_rank",
    "yardsplay_off_rank",
    "yardsgame_off_rank",
    "drivesgame_off_rank",
    "yardsdrive_off_rank",
    "playsdrive_off_rank",
    "play_stuffed_off_rank",
    "red_zone_success_off_rank",
    "third_down_success_off_rank",
    "late_down_success_off_rank",
    "third_down_distance_off_rank",
    "start_position_off_rank",
    "havoc_off_rank",
    "explosive_off_rank",
    "passrate_off_rank",
    "rushrate_off_rank",
    "nonExplosiveEpaPerPlay_off_rank",
    "line_yards_off_rank",
    "opportunity_rate_off_rank",
    "plays_def",
    "playsgame_def",
    "passrate_def",
    "rushrate_def",
    "havoc_def",
    "explosive_def",
    "TEPA_def",
    "EPAplay_def",
    "EPAdrive_def",
    "EPAgame_def",
    "yards_def",
    "yardsplay_def",
    "yardsgame_def",
    "play_stuffed_def",
    "drives_def",
    "drivesgame_def",
    "pts_per_opp_def",
    "turnovers_def",
    "yardsdrive_def",
    "playsdrive_def",
    "success_def",
    "red_zone_success_def",
    "third_down_success_def",
    "third_down_distance_def",
    "late_down_success_def",
    "early_down_EPA_def",
    "start_position_def",
    "nonExplosiveEpaPerPlay_def",
    "line_yards_def",
    "opportunity_rate_def",
    "playsgame_def_rank",
    "TEPA_def_rank",
    "EPAgame_def_rank",
    "EPAplay_def_rank",
    "EPAdrive_def_rank",
    "early_down_EPA_def_rank",
    "success_def_rank",
    "yards_def_rank",
    "yardsplay_def_rank",
    "yardsgame_def_rank",
    "drivesgame_def_rank",
    "yardsdrive_def_rank",
    "playsdrive_def_rank",
    "play_stuffed_def_rank",
    "red_zone_success_def_rank",
    "third_down_success_def_rank",
    "late_down_success_def_rank",
    "third_down_distance_def_rank",
    "start_position_def_rank",
    "havoc_def_rank",
    "explosive_def_rank",
    "passrate_def_rank",
    "rushrate_def_rank",
    "nonExplosiveEpaPerPlay_def_rank",
    "line_yards_def_rank",
    "opportunity_rate_def_rank",
    "TEPA_margin",
    "EPAplay_margin",
    "EPAdrive_margin",
    "EPAgame_margin",
    "success_margin",
    "yardsplay_margin",
    "TEPA_margin_rank",
    "EPAgame_margin_rank",
    "EPAdrive_margin_rank",
    "EPAplay_margin_rank",
    "success_margin_rank",
    "yardsplay_margin_rank",
    "start_position_margin",
    "pts_per_opp_margin",
    "turnover_margin",
    "start_position_margin_rank",
    "total_available_yards_off",
    "total_gained_yards_off",
    "available_yards_pct_off",
    "available_yards_pct_off_rank",
    "total_available_yards_def",
    "total_gained_yards_def",
    "available_yards_pct_def",
    "available_yards_pct_def_rank",
    "total_available_yards_margin",
    "total_gained_yards_margin",
    "available_yards_pct_margin",
    "total_available_yards_margin_rank",
    "total_gained_yards_margin_rank",
    "available_yards_pct_margin_rank",
    "plays_off_pass",
    "playsgame_off_pass",
    "passrate_off_pass",
    "rushrate_off_pass",
    "havoc_off_pass",
    "explosive_off_pass",
    "TEPA_off_pass",
    "EPAplay_off_pass",
    "EPAdrive_off_pass",
    "EPAgame_off_pass",
    "yards_off_pass",
    "yardsplay_off_pass",
    "yardsgame_off_pass",
    "play_stuffed_off_pass",
    "drives_off_pass",
    "drivesgame_off_pass",
    "yardsdrive_off_pass",
    "playsdrive_off_pass",
    "success_off_pass",
    "red_zone_success_off_pass",
    "third_down_success_off_pass",
    "third_down_distance_off_pass",
    "late_down_success_off_pass",
    "early_down_EPA_off_pass",
    "nonExplosiveEpaPerPlay_off_pass",
    "line_yards_off_pass",
    "opportunity_rate_off_pass",
    "playsgame_off_pass_rank",
    "TEPA_off_pass_rank",
    "EPAgame_off_pass_rank",
    "EPAplay_off_pass_rank",
    "EPAdrive_off_pass_rank",
    "early_down_EPA_off_pass_rank",
    "success_off_pass_rank",
    "yards_off_pass_rank",
    "yardsplay_off_pass_rank",
    "yardsgame_off_pass_rank",
    "drivesgame_off_pass_rank",
    "yardsdrive_off_pass_rank",
    "playsdrive_off_pass_rank",
    "play_stuffed_off_pass_rank",
    "red_zone_success_off_pass_rank",
    "third_down_success_off_pass_rank",
    "late_down_success_off_pass_rank",
    "third_down_distance_off_pass_rank",
    "havoc_off_pass_rank",
    "explosive_off_pass_rank",
    "passrate_off_pass_rank",
    "rushrate_off_pass_rank",
    "nonExplosiveEpaPerPlay_off_pass_rank",
    "line_yards_off_pass_rank",
    "opportunity_rate_off_pass_rank",
    "plays_def_pass",
    "playsgame_def_pass",
    "passrate_def_pass",
    "rushrate_def_pass",
    "havoc_def_pass",
    "explosive_def_pass",
    "TEPA_def_pass",
    "EPAplay_def_pass",
    "EPAdrive_def_pass",
    "EPAgame_def_pass",
    "yards_def_pass",
    "yardsplay_def_pass",
    "yardsgame_def_pass",
    "play_stuffed_def_pass",
    "drives_def_pass",
    "drivesgame_def_pass",
    "yardsdrive_def_pass",
    "playsdrive_def_pass",
    "success_def_pass",
    "red_zone_success_def_pass",
    "third_down_success_def_pass",
    "third_down_distance_def_pass",
    "late_down_success_def_pass",
    "early_down_EPA_def_pass",
    "nonExplosiveEpaPerPlay_def_pass",
    "line_yards_def_pass",
    "opportunity_rate_def_pass",
    "playsgame_def_pass_rank",
    "TEPA_def_pass_rank",
    "EPAgame_def_pass_rank",
    "EPAplay_def_pass_rank",
    "EPAdrive_def_pass_rank",
    "early_down_EPA_def_pass_rank",
    "success_def_pass_rank",
    "yards_def_pass_rank",
    "yardsplay_def_pass_rank",
    "yardsgame_def_pass_rank",
    "drivesgame_def_pass_rank",
    "yardsdrive_def_pass_rank",
    "playsdrive_def_pass_rank",
    "play_stuffed_def_pass_rank",
    "red_zone_success_def_pass_rank",
    "third_down_success_def_pass_rank",
    "late_down_success_def_pass_rank",
    "third_down_distance_def_pass_rank",
    "havoc_def_pass_rank",
    "explosive_def_pass_rank",
    "passrate_def_pass_rank",
    "rushrate_def_pass_rank",
    "nonExplosiveEpaPerPlay_def_pass_rank",
    "line_yards_def_pass_rank",
    "opportunity_rate_def_pass_rank",
    "TEPA_margin_pass",
    "EPAplay_margin_pass",
    "EPAdrive_margin_pass",
    "EPAgame_margin_pass",
    "success_margin_pass",
    "yardsplay_margin_pass",
    "TEPA_margin_pass_rank",
    "EPAgame_margin_pass_rank",
    "EPAdrive_margin_pass_rank",
    "EPAplay_margin_pass_rank",
    "success_margin_pass_rank",
    "yardsplay_margin_pass_rank",
    "plays_off_rush",
    "playsgame_off_rush",
    "passrate_off_rush",
    "rushrate_off_rush",
    "havoc_off_rush",
    "explosive_off_rush",
    "TEPA_off_rush",
    "EPAplay_off_rush",
    "EPAdrive_off_rush",
    "EPAgame_off_rush",
    "yards_off_rush",
    "yardsplay_off_rush",
    "yardsgame_off_rush",
    "play_stuffed_off_rush",
    "drives_off_rush",
    "drivesgame_off_rush",
    "yardsdrive_off_rush",
    "playsdrive_off_rush",
    "success_off_rush",
    "red_zone_success_off_rush",
    "third_down_success_off_rush",
    "third_down_distance_off_rush",
    "late_down_success_off_rush",
    "early_down_EPA_off_rush",
    "nonExplosiveEpaPerPlay_off_rush",
    "line_yards_off_rush",
    "opportunity_rate_off_rush",
    "playsgame_off_rush_rank",
    "TEPA_off_rush_rank",
    "EPAgame_off_rush_rank",
    "EPAplay_off_rush_rank",
    "EPAdrive_off_rush_rank",
    "early_down_EPA_off_rush_rank",
    "success_off_rush_rank",
    "yards_off_rush_rank",
    "yardsplay_off_rush_rank",
    "yardsgame_off_rush_rank",
    "drivesgame_off_rush_rank",
    "yardsdrive_off_rush_rank",
    "playsdrive_off_rush_rank",
    "play_stuffed_off_rush_rank",
    "red_zone_success_off_rush_rank",
    "third_down_success_off_rush_rank",
    "late_down_success_off_rush_rank",
    "third_down_distance_off_rush_rank",
    "havoc_off_rush_rank",
    "explosive_off_rush_rank",
    "passrate_off_rush_rank",
    "rushrate_off_rush_rank",
    "nonExplosiveEpaPerPlay_off_rush_rank",
    "line_yards_off_rush_rank",
    "opportunity_rate_off_rush_rank",
    "plays_def_rush",
    "playsgame_def_rush",
    "passrate_def_rush",
    "rushrate_def_rush",
    "havoc_def_rush",
    "explosive_def_rush",
    "TEPA_def_rush",
    "EPAplay_def_rush",
    "EPAdrive_def_rush",
    "EPAgame_def_rush",
    "yards_def_rush",
    "yardsplay_def_rush",
    "yardsgame_def_rush",
    "play_stuffed_def_rush",
    "drives_def_rush",
    "drivesgame_def_rush",
    "yardsdrive_def_rush",
    "playsdrive_def_rush",
    "success_def_rush",
    "red_zone_success_def_rush",
    "third_down_success_def_rush",
    "third_down_distance_def_rush",
    "late_down_success_def_rush",
    "early_down_EPA_def_rush",
    "nonExplosiveEpaPerPlay_def_rush",
    "line_yards_def_rush",
    "opportunity_rate_def_rush",
    "playsgame_def_rush_rank",
    "TEPA_def_rush_rank",
    "EPAgame_def_rush_rank",
    "EPAplay_def_rush_rank",
    "EPAdrive_def_rush_rank",
    "early_down_EPA_def_rush_rank",
    "success_def_rush_rank",
    "yards_def_rush_rank",
    "yardsplay_def_rush_rank",
    "yardsgame_def_rush_rank",
    "drivesgame_def_rush_rank",
    "yardsdrive_def_rush_rank",
    "playsdrive_def_rush_rank",
    "play_stuffed_def_rush_rank",
    "red_zone_success_def_rush_rank",
    "third_down_success_def_rush_rank",
    "late_down_success_def_rush_rank",
    "third_down_distance_def_rush_rank",
    "havoc_def_rush_rank",
    "explosive_def_rush_rank",
    "passrate_def_rush_rank",
    "rushrate_def_rush_rank",
    "nonExplosiveEpaPerPlay_def_rush_rank",
    "line_yards_def_rush_rank",
    "opportunity_rate_def_rush_rank",
    "TEPA_margin_rush",
    "EPAplay_margin_rush",
    "EPAdrive_margin_rush",
    "EPAgame_margin_rush",
    "success_margin_rush",
    "yardsplay_margin_rush",
    "TEPA_margin_rush_rank",
    "EPAgame_margin_rush_rank",
    "EPAdrive_margin_rush_rank",
    "EPAplay_margin_rush_rank",
    "success_margin_rush_rank",
    "yardsplay_margin_rush_rank",
    "fbs_class",
    "valid_games",
    "adj_off_epa",
    "adj_def_epa",
    "def_strength_faced",
    "off_strength_faced",
    "net_adj_epa",
    "adj_off_epa_rank",
    "adj_def_epa_rank",
    "net_adj_epa_rank",
]

// 'team-season-bands': the five team-season quantiles the team trend chart's box draws (min, q1, median, q3, max);
// each is breaks[100 * p] of sdv-db's team_summaries/percentiles row
export const TEAM_SEASON_PCTILES = [0.01, 0.25, 0.5, 0.75, 0.99];

// TFD-2g: the defense-vs-position producer's floor (CFB rosters carry usable positions from 2014, cfb-data #137)
export const DVP_FIRST_SEASON = 2014;

// The college team boards behind their own flags, [category slug, flag]: the route (routes/leaderboards.ts) and the
// sitemap both read this, so a board's promotion is one flag flip for both
export const CFB_FLAGGED_TEAM_CATEGORIES: readonly (readonly [string, string])[] = [
    ['drive-efficiency', 'cfb-drive-efficiency'], ['deserved-wins', 'cfb-deserved-wins'], ['position-defense', 'cfb-defense-vs-position'],
    ['turnover-luck', 'cfb-turnover-luck'], ['situational', 'cfb-situational'], ['fourth-downs', 'cfb-fourth-downs'],
];
// The NFL team boards behind their own flags (Plus boards, owner 2026-12-06), [category slug, flag]: published
// nfl.team_summaries columns, read like the public NFL categories (retrieveTeamSummaries selects each with its `_rank`)
// The college boards' NFL twins (owner 2026-12-10, parity Q2) read their own tables (resources/sdv.ts)
export const NFL_FLAGGED_TEAM_CATEGORIES: readonly (readonly [string, string])[] = [
    ['turnover-luck', 'nfl-turnover-luck'], ['situational', 'nfl-situational'],
    ['position-defense', 'nfl-defense-vs-position'], ['deserved-wins', 'nfl-deserved-wins'], ['drive-efficiency', 'nfl-drive-efficiency'],
];
// nfl.paper_index_games (read 2026-12-10) scores every game from 2008 on and in 2006; 2002-04 and 2007 miss some games
// (2003 week 1 has 4), and 2005 holds 17 games in all. The board starts at the first unbroken fully scored run
export const NFL_DESERVED_WINS_FIRST_SEASON = 2008;
/** A flagged team board's first season, when its producer starts later than the site's seasons (the route 404s before it). nfl.defense_vs_position starts in 1999, before the NFL site's 2002. */
export const teamCategoryFirstSeason = (category: string, league: string = 'cfb'): number | undefined =>
    league === 'nfl' ? (category === 'deserved-wins' ? NFL_DESERVED_WINS_FIRST_SEASON : undefined)
        : category === 'position-defense' ? DVP_FIRST_SEASON : undefined;
// the opponent-adjusted drive rating (fei_*) is college only until an NFL producer publishes it
const NFL_UNPUBLISHED_TEAM_COLUMNS = ['fei_net', 'fei_off', 'fei_def'];
export const SDV_TEAM_METRIC_CATEGORIES: Record<string, Record<string, string>> = {
    // NFL-only categories (rbsdm.com parity) -- columns the nfl-data producer
    // adds to team_summaries; the college grid never has them (utils/league.ts
    // decides which league offers which category)
    "tendencies": {
        "pass_rate_off": "Pass Rate",
        "xpass_rate_off": "Expected Pass Rate",
        "pass_oe_off": "PROE",
        "neutral_pass_rate_off": "Neutral Pass Rate",
        "neutral_xpass_rate_off": "Neutral Expected",
        "neutral_pass_oe_off": "Neutral PROE",
        "series_conv_off": "Series Conv %",
        "series_conv_def": "Opp Series Conv %",
    },
    "fourth-downs": {
        "fourth_decisions_off": "Decisions",
        "fourth_go_rate_off": "Go Rate",
        "fourth_go_expected_off": "Model Go Rate",
        "fourth_go_over_expected_off": "Go Rate Over Expected",
        "fourth_go_boost_off": "Avg Boost",
        "fourth_go_when_recommended_off": "Went When Told To",
    },
    "luck": {
        "luck_fumble_rec_pct_off": "Own Fumbles Recovered",
        "luck_fumble_rec_pct_def": "Opp Fumbles Recovered",
        "luck_opp_fg_pct_def": "Opp FG%",
    },
    // Both leagues, behind 'nfl-turnover-luck' and 'cfb-turnover-luck' (routes/leaderboards.ts flaggedTeamCategories): per-game giveaways and takeaways
    // against the producer's expected count from the plays that could turn the ball over. Every column carries a `_rank`, 1 best;
    // the luck columns lead, so the board opens sorted by turnover luck (utils/misc.ts modifyMetricForCategory)
    "turnover-luck": {
        "turnover_luck": "Turnover Luck (pts/G)",
        "turnover_luck_off": "Offense Luck (pts/G)",
        "turnover_luck_def": "Defense Luck (pts/G)",
        "turnovers_off": "Giveaways/G",
        "expected_turnovers_off": "Exp Giveaways/G",
        "turnovers_def": "Takeaways/G",
        "expected_turnovers_def": "Exp Takeaways/G",
        "turnover_margin": "TO Margin/G",
        "expected_turnover_margin": "Exp TO Margin/G",
    },
    // Both leagues, behind 'nfl-situational' and 'cfb-situational': early downs, third downs and the red zone, offense and defense
    "situational": {
        "early_down_EPA_off": "Early Down EPA/Play",
        "early_down_EPA_def": "Opp Early Down EPA/Play",
        "third_down_success_off": "3rd Down SR",
        "third_down_success_def": "Opp 3rd Down SR",
        "third_down_distance_off": "3rd Down Distance",
        "third_down_distance_def": "Opp 3rd Down Distance",
        "red_zone_success_off": "Red Zone SR",
        "red_zone_success_def": "Opp Red Zone SR",
    },
    // CFBE-1g, college only, behind 'cfb-drive-efficiency' (routes/leaderboards.ts flaggedTeamCategories): the fei_*
    // columns are cfb.ratings', the rest team_summaries' (resources/sdv.ts retrieveDriveEfficiency)
    "drive-efficiency": {
        "fei_net": "Net Adj EPA/Drive",
        "fei_off": "Off Adj EPA/Drive",
        "fei_def": "Def Adj EPA/Drive",
        "pts_per_drive_margin": "Net Pts/Drive",
        "pts_per_drive_off": "Off Pts/Drive",
        "pts_per_drive_def": "Def Pts/Drive",
        "drivesgame_off": "Drives/Game",
        "def_strength_faced": "Opp Defenses Faced",
        "off_strength_faced": "Opp Offenses Faced",
    },
    // TFD-2g, college only, behind 'cfb-defense-vs-position' (routes/leaderboards.ts flaggedTeamCategories; first season
    // DVP_FIRST_SEASON): what each
    // defense allowed to the position group in the key, cfb.defense_vs_position pivoted per defense
    // (resources/sdv.ts retrieveDefenseVsPosition)
    "position-defense": {
        "qb_epa_per_play_allowed": "QB EPA/Play",
        "rb_epa_per_play_allowed": "RB EPA/Play",
        "wr_epa_per_play_allowed": "WR EPA/Play",
        "te_epa_per_play_allowed": "TE EPA/Play",
        "qb_success_rate_allowed": "QB SR%",
        "rb_success_rate_allowed": "RB SR%",
        "wr_success_rate_allowed": "WR SR%",
        "te_success_rate_allowed": "TE SR%",
        "rb_rush_yards_per_carry_allowed": "RB Yards/Carry",
        "wr_yards_per_target_allowed": "WR Yards/Target",
        "te_yards_per_target_allowed": "TE Yards/Target",
    },
    // CFBE-5g, college only, behind 'cfb-deserved-wins' (routes/leaderboards.ts flaggedTeamCategories): published
    // cfb.team_summaries columns (cfbfastR-cfb-data #138; paper_index_wins #188), read by resources/sdv.ts
    // retrieveDeservedWins. A row reads wins, deserved wins, then luck. Only the two luck columns carry a producer
    // `_rank`, so only they sort (SDV_TEAM_UNRANKED_COLUMNS); the default sort is the first of them
    // (utils/misc.ts modifyMetricForCategory skips an unranked column)
    "deserved-wins": {
        "paper_index_wins": "Wins",
        "deserved_wins": "Deserved Wins",
        "luck_wins": "Wins Over Deserved",
        "luck_z": "Luck Z-Score",
        "paper_index_games_n": "Games Counted",
    },
    "differential": {
        "net_adj_epa": "Adj EPA/Play",
        "EPAplay_margin": "EPA/Play",
        "yardsplay_margin": "Yards/Play",
        "success_margin": "SR%",
    },
    "offensive": {
        "adj_off_epa": "Adj EPA/Play",
        "EPAplay_off": "EPA/Play",
        "yardsplay_off": "Yards/Play",
        "success_off": "SR%",

        "EPAplay_off_pass": "EPA/DB",
        "yardsplay_off_pass": "Yards/DB",
        "success_off_pass": "Pass SR%",

        "EPAplay_off_rush": "EPA/Rush",
        "yardsplay_off_rush": "Yards/Rush",
        "success_off_rush": "Rush SR%",

        "havoc_off": "Havoc %"
    }, 
    "defensive": {
        "adj_def_epa": "Adj EPA/Play",
        "EPAplay_def": "EPA/Play",
        "yardsplay_def": "Yards/Play",
        "success_def": "SR%",

        "EPAplay_def_pass": "EPA/DB",
        "yardsplay_def_pass": "Yards/DB",
        "success_def_pass": "Pass SR%",

        "EPAplay_def_rush": "EPA/Rush",
        "yardsplay_def_rush": "Yards/Rush",
        "success_def_rush": "Rush SR%",

        "havoc_def": "Havoc %"
    }
}

// College boards that share an NFL board's slug but not its columns. 'cfb-fourth-downs' (/year/<y>/teams/fourth-downs):
// cfb.team_summaries has no fourth_go_* columns, so the board reads cfb.team_tendencies, the head-coach Fourth Downs
// board's producer columns, ranked over the FBS teams here (resources/sdv.ts rankCfbFourthDowns). Model Go Rate is the
// producer's fourth_model_go over fourth_decisions; every other value is the producer's own column.
export const CFB_TEAM_METRIC_CATEGORIES: Record<string, Record<string, string>> = {
    "fourth-downs": {
        "fourth_decisions": "Decisions",
        "go_rate": "Go Rate",
        "fourth_model_go_rate": "Model Go Rate",
        "go_rate_when_model_says_go": "Went When Told Go",
        "fourth_agreement_rate": "Model Agreement",
        "fourth_conversion_rate": "Conversion Rate",
        "fourth_wp_left_per_decision": "WP Left/Decision",
        "fourth_wp_left": "Total WP Left",
    },
};
/** A team board's columns for a league: the college override where there is one, otherwise the shared map, less any column
 * the league's producer does not publish (the NFL drive board's fei_*). */
export function teamBoardColumns(category: string, league?: string): Record<string, string> | undefined {
    if (league === 'cfb' && Object.hasOwn(CFB_TEAM_METRIC_CATEGORIES, category)) return CFB_TEAM_METRIC_CATEGORIES[category];
    const columns = Object.hasOwn(SDV_TEAM_METRIC_CATEGORIES, category) ? SDV_TEAM_METRIC_CATEGORIES[category] : undefined;
    // the NFL publishes no opponent-adjusted drive rating: its drive board has no fei_* (NFL_UNPUBLISHED_TEAM_COLUMNS)
    if (!columns || league !== 'nfl' || category !== 'drive-efficiency') return columns;
    return Object.fromEntries(Object.entries(columns).filter(([k]) => !NFL_UNPUBLISHED_TEAM_COLUMNS.includes(k)));
}

export const SDV_TEAM_METRIC_FORMATTING_VALUES: Record<string, Record<string, number[]>> = {
    // [multiplier, power10, fixed]; pass_oe / neutral_pass_oe are already percentage points
    "tendencies": {
        "pass_rate_off": [ 100, 2, 1 ],
        "xpass_rate_off": [ 100, 2, 1 ],
        "pass_oe_off": [ 1, 2, 1 ],
        "neutral_pass_rate_off": [ 100, 2, 1 ],
        "neutral_xpass_rate_off": [ 100, 2, 1 ],
        "neutral_pass_oe_off": [ 1, 2, 1 ],
        "series_conv_off": [ 100, 2, 1 ],
        "series_conv_def": [ 100, 2, 1 ],
    },
    "fourth-downs": {
        "fourth_decisions_off": [ 1, 0, 0 ],
        "fourth_go_rate_off": [ 100, 2, 1 ],
        "fourth_go_expected_off": [ 100, 2, 1 ],
        "fourth_go_over_expected_off": [ 100, 2, 1 ],
        "fourth_go_boost_off": [ 1, 2, 2 ],
        "fourth_go_when_recommended_off": [ 100, 2, 1 ],
        // the college board's columns (CFB_TEAM_METRIC_CATEGORIES); the two WP-left columns are already percentage points
        "fourth_decisions": [ 1, 0, 0 ],
        "go_rate": [ 100, 2, 1 ],
        "fourth_model_go_rate": [ 100, 2, 1 ],
        "go_rate_when_model_says_go": [ 100, 2, 1 ],
        "fourth_agreement_rate": [ 100, 2, 1 ],
        "fourth_conversion_rate": [ 100, 2, 1 ],
        "fourth_wp_left_per_decision": [ 1, 2, 2 ],
        "fourth_wp_left": [ 1, 1, 1 ],
    },
    "luck": {
        "luck_fumble_rec_pct_off": [ 100, 2, 1 ],
        "luck_fumble_rec_pct_def": [ 100, 2, 1 ],
        "luck_opp_fg_pct_def": [ 100, 2, 1 ],
    },
    "turnover-luck": {
        "turnovers_off": [ 1, 2, 2 ],
        "expected_turnovers_off": [ 1, 2, 2 ],
        "turnovers_def": [ 1, 2, 2 ],
        "expected_turnovers_def": [ 1, 2, 2 ],
        "turnover_margin": [ 1, 2, 2 ],
        "expected_turnover_margin": [ 1, 2, 2 ],
        "turnover_luck_off": [ 1, 2, 2 ],
        "turnover_luck_def": [ 1, 2, 2 ],
        "turnover_luck": [ 1, 2, 2 ],
    },
    "situational": {
        "early_down_EPA_off": [ 1, 2, 2 ],
        "early_down_EPA_def": [ 1, 2, 2 ],
        "third_down_success_off": [ 100, 2, 1 ],
        "third_down_success_def": [ 100, 2, 1 ],
        "third_down_distance_off": [ 1, 2, 1 ],
        "third_down_distance_def": [ 1, 2, 1 ],
        "red_zone_success_off": [ 100, 2, 1 ],
        "red_zone_success_def": [ 100, 2, 1 ],
    },
    "drive-efficiency": {
        "fei_net": [ 1, 2, 2 ],
        "fei_off": [ 1, 2, 2 ],
        "fei_def": [ 1, 2, 2 ],
        "pts_per_drive_margin": [ 1, 2, 2 ],
        "pts_per_drive_off": [ 1, 2, 2 ],
        "pts_per_drive_def": [ 1, 2, 2 ],
        "drivesgame_off": [ 1, 1, 1 ],
        "def_strength_faced": [ 1, 3, 3 ],
        "off_strength_faced": [ 1, 3, 3 ],
    },
    "position-defense": {
        "qb_epa_per_play_allowed": [ 1, 2, 2 ],
        "rb_epa_per_play_allowed": [ 1, 2, 2 ],
        "wr_epa_per_play_allowed": [ 1, 2, 2 ],
        "te_epa_per_play_allowed": [ 1, 2, 2 ],
        "qb_success_rate_allowed": [ 100, 2, 1 ],
        "rb_success_rate_allowed": [ 100, 2, 1 ],
        "wr_success_rate_allowed": [ 100, 2, 1 ],
        "te_success_rate_allowed": [ 100, 2, 1 ],
        "rb_rush_yards_per_carry_allowed": [ 1, 2, 2 ],
        "wr_yards_per_target_allowed": [ 1, 2, 2 ],
        "te_yards_per_target_allowed": [ 1, 2, 2 ],
    },
    // Wins Over Deserved and Deserved Wins at the same precision; the two counts are whole numbers
    "deserved-wins": {
        "paper_index_wins": [ 1, 0, 0 ],
        "deserved_wins": [ 1, 1, 1 ],
        "luck_wins": [ 1, 1, 1 ],
        "luck_z": [ 1, 2, 2 ],
        "paper_index_games_n": [ 1, 0, 0 ],
    },
    "differential": {
        "net_adj_epa": [ 1, 2, 2 ],
        "EPAplay_margin": [ 1, 2, 2 ],
        "yardsplay_margin": [ 1, 2, 2 ],
        "success_margin": [ 100, 2, 1 ]
    }, 
    "offensive": {
        "adj_off_epa": [ 1, 2, 2 ],
        "EPAplay_off": [ 1, 2, 2 ],
        "yardsplay_off": [ 1, 2, 2 ],
        "success_off": [ 100, 2, 1 ],
        "EPAplay_off_pass": [ 1, 2, 2 ],
        "yardsplay_off_pass": [ 1, 2, 2 ],
        "success_off_pass": [ 100, 2, 1 ],
        "EPAplay_off_rush": [ 1, 2, 2 ],
        "yardsplay_off_rush": [ 1, 2, 2 ],
        "success_off_rush": [ 100, 2, 1 ],
        "havoc_off": [ 100, 2, 1 ]
    }, 
    "defensive": {
        "adj_def_epa": [ 1, 2, 2 ],
        "EPAplay_def": [ 1, 2, 2 ],
        "yardsplay_def": [ 1, 2, 2 ],
        "success_def": [ 100, 2, 1 ],
        "EPAplay_def_pass": [ 1, 2, 2 ],
        "yardsplay_def_pass": [ 1, 2, 2 ],
        "success_def_pass": [ 100, 2, 1 ],
        "EPAplay_def_rush": [ 1, 2, 2 ],
        "yardsplay_def_rush": [ 1, 2, 2 ],
        "success_def_rush": [ 100, 2, 1 ],
        "havoc_def": [ 100, 2, 1 ]
    }
};

/**
 * Leaderboard metric key -> glossary term (utils/metricHelp.ts), first match wins. Covers the team keys
 * (success_off, EPAplay_margin, ...) and the player keys (success, EPAplay). Delete once F13's metric
 * registry carries a glossary_slug per metric.
 */
export const METRIC_GLOSSARY_TERMS: [RegExp, string][] = [
    // TFD-5g's consistency columns, ahead of the EPA/play pattern their EPAplay_ keys would otherwise match
    [/^EPAplay_sd$/, "Game-to-game spread (σ)"],
    [/^EPAplay_p10$/, "Floor (EPA/play)"],
    [/^EPAplay_p90$/, "Ceiling (EPA/play)"],
    [/^boom_rate$/, "Boom rate"],
    [/^bust_rate$/, "Bust rate"],
    [/^success(_|$)/, "Successful play / Success Rate"],
    [/^EPAplay(_|$)/, "EPA per play (EPA/play)"],
    [/adj_.*epa|^net_adj_epa$/, "Adjusted EPA/Play"],
    [/^havoc(_|$)/, "Havoc Rate"],
    [/^explosive/, "Explosive play / Explosiveness"],
    [/^TEPA$/, "Expected points added (EPA)"],
    // the 'cfb-drive-efficiency' board's columns; their entries are flag-tagged in static/glossary.json
    [/^fei_/, "Adjusted EPA/Drive"],
    [/^pts_per_drive_/, "Points per drive"],
    [/_strength_faced$/, "Strength faced"],
    // the 'cfb-defense-vs-position' board's columns; its entry is flag-tagged in static/glossary.json
    [/^(qb|rb|wr|te)_.*_allowed$/, "Defense vs position"],
    // the 'cfb-deserved-wins' board's columns; exact names, so the turnover-luck columns never match
    [/^deserved_wins$/, "Deserved wins"],
    [/^luck_(wins|z)$/, "Luck (wins over deserved)"],
];

export const SDV_TEAM_METRIC_HOVER_TEXT: Record<string, Record<string, string>> = {
    "tendencies": {
        "pass_oe_off": "Pass rate over expected, in percentage points: actual pass rate minus the model's expected pass rate for the same situations.",
        "neutral_pass_rate_off": "Neutral: 1st/2nd down, win probability 20-80%, outside the two-minute warning, first three quarters.",
        "neutral_pass_oe_off": "Neutral: 1st/2nd down, win probability 20-80%, outside the two-minute warning, first three quarters.",
        "series_conv_off": "Share of offensive series (a set of downs) ending in a first down or touchdown. QB-kneel series excluded.",
        "series_conv_def": "Share of opponents' series against this defense ending in a first down or touchdown. Lower is better; ranked with the lowest first.",
    },
    "fourth-downs": {
        "fourth_go_expected_off": "Share of this team's fourth-down decisions on which the win-probability model recommended going for it.",
        "fourth_go_boost_off": "Average win-probability gain (points) of going, on the decisions where the model recommended going.",
        "fourth_go_when_recommended_off": "Share of model-recommended go decisions on which the team actually went for it.",
        // the college board's columns (the head-coach Fourth Downs board's copy)
        "fourth_decisions": "Fourth-down runs, passes, sacks, punts and field goals that stood, plus any non-kick snap the defense's foul made a first down; kneels and other snaps a penalty wiped out are left out.",
        "go_rate": "Share of fourth-down decisions where the offense went for it.",
        "fourth_model_go_rate": "Share of fourth-down decisions where the model said go.",
        "go_rate_when_model_says_go": "Go rate on the fourth downs where the model said go.",
        "fourth_agreement_rate": "Share of fourth-down decisions matching the model's exact call: go, field goal or punt.",
        "fourth_conversion_rate": "Share of fourth-down attempts converted.",
        "fourth_wp_left_per_decision": "Win probability left on the field per fourth-down decision, in percentage points. Lower is better; ranked with the lowest first.",
        "fourth_wp_left": "Win probability left on the field over every fourth-down decision, in percentage points. Lower is better; ranked with the lowest first.",
    },
    "luck": {
        "luck_opp_fg_pct_def": "Opponents' field-goal percentage against this team. Lower is luckier; ranked with the lowest first.",
    },
    "turnover-luck": {
        "turnovers_off": "Turnovers lost per game. Lower is better; ranked with the lowest first.",
        "expected_turnovers_off": "Turnovers per game an average team would lose on this offense's plays, counting fumbles as 50/50 and interceptions at the league share of passes defensed. Lower is better.",
        "turnovers_def": "Takeaways per game.",
        "expected_turnovers_def": "Takeaways per game an average defense would get on the plays this defense faced, counted the same way.",
        "turnover_margin": "Takeaways minus giveaways, per game.",
        "expected_turnover_margin": "Expected takeaways minus expected giveaways, per game.",
        "turnover_luck_off": "Points per game the offense's giveaways were worth against expectation: 5 x (expected - actual giveaways). Positive: fewer giveaways than expected (lucky). Ranked luckiest first.",
        "turnover_luck_def": "Points per game the defense's takeaways were worth against expectation: 5 x (actual - expected takeaways). Positive: more takeaways than expected (lucky). Ranked luckiest first.",
        "turnover_luck": "Offense luck plus defense luck, in points per game. Turnover luck tends not to persist from one stretch of games to the next. Ranked luckiest first.",
    },
    "situational": {
        "early_down_EPA_def": "EPA per play allowed on first and second down. Lower is better; ranked with the lowest first.",
        "third_down_success_def": "Opponents' success rate on third down. Lower is better; ranked with the lowest first.",
        "third_down_distance_off": "Average yards to go on third down. Shorter is better; ranked with the shortest first.",
        "third_down_distance_def": "Average yards to go on opponents' third downs. Longer is better for the defense; ranked with the longest first.",
        "red_zone_success_def": "Opponents' success rate inside this team's 20. Lower is better; ranked with the lowest first.",
    },
    "drive-efficiency": {
        "fei_net": "Opponent-adjusted EPA per drive, offense minus defense: each drive's summed EPA (special-teams snaps included) fit through a ridge regression on opponent and home field.",
        "fei_off": "Opponent-adjusted EPA per offensive drive.",
        "fei_def": "Opponent-adjusted EPA per drive allowed. Lower is better; ranked with the lowest first.",
        "pts_per_drive_def": "Points allowed per opponent drive. Lower is better; ranked with the lowest first.",
        "def_strength_faced": "How good the defenses this offense played were: their average opponent-adjusted EPA/play allowed. Lower is tougher; ranked toughest first.",
        "off_strength_faced": "How good the offenses this defense played were: their average opponent-adjusted EPA/play. Higher is tougher; ranked toughest first.",
    },
    "position-defense": {
        "qb_epa_per_play_allowed": "Opposing QBs' EPA per play against this defense: every dropback (passes and sacks) plus QB runs, scrambles included. Lower is better; ranked with the lowest first.",
        "rb_epa_per_play_allowed": "Opposing RBs' EPA per play against this defense: their carries plus the passes thrown to them. Lower is better; ranked with the lowest first.",
        "wr_epa_per_play_allowed": "Opposing WRs' EPA per play against this defense: the passes thrown to them (targets naming a receiver) plus their carries. Most incompletions and every interception name no receiver, so this runs above QB EPA/play; compare it across defenses. Lower is better; ranked with the lowest first.",
        "te_epa_per_play_allowed": "Opposing TEs' EPA per play against this defense: the passes thrown to them (targets naming a receiver) plus their carries. Most incompletions and every interception name no receiver, so this runs above QB EPA/play; compare it across defenses. Lower is better; ranked with the lowest first.",
        "rb_rush_yards_per_carry_allowed": "Rushing yards per carry by opposing RBs. Lower is better; ranked with the lowest first.",
        "wr_yards_per_target_allowed": "Receiving yards per target to opposing WRs, on targets naming a receiver (an incompletion counts 0). ESPN names no receiver on most incompletions and every interception, so this runs higher than yards per pass. Lower is better; ranked with the lowest first.",
        "te_yards_per_target_allowed": "Receiving yards per target to opposing TEs, on targets naming a receiver (an incompletion counts 0). ESPN names no receiver on most incompletions and every interception, so this runs higher than yards per pass. Lower is better; ranked with the lowest first.",
    },
    "deserved-wins": {
        "paper_index_wins": "Actual wins in the games counted, the same games deserved wins add up over. It can differ from the team's record: a game the model does not score is not counted. Not ranked.",
        "luck_wins": "Actual wins minus deserved wins over the same games. Positive: won more than the model says its play earned (lucky); negative: fewer (unlucky). Ranked luckiest first.",
        "luck_z": "Wins over deserved divided by how far the team's wins could swing by chance if every game went at its Deserved Win %. Not on a normal scale before about 8 games. Ranked luckiest first.",
        "deserved_wins": "A model estimate: the sum of this team's Deserved Win % over its games. Not ranked.",
        "paper_index_games_n": "Games counted: completed games with a winner where both teams ran at least 20 scrimmage snaps, FCS opponents and the postseason included.",
    },
    "differential": {
        "net_adj_epa": METHOD_NOTES.adjusted,
    }, 
    "offensive": {
        "adj_off_epa": METHOD_NOTES.adjusted,
        "EPAplay_off_pass": "DB: Dropbacks, includes pass attempts and sacks.",
        "yardsplay_off_pass": "DB: Dropbacks, includes pass attempts and sacks.",
    }, 
    "defensive": {
        "adj_def_epa": METHOD_NOTES.adjusted,
        "EPAplay_def_pass": "DB: Dropbacks, includes pass attempts and sacks.",
        "yardsplay_def_pass": "DB: Dropbacks, includes pass attempts and sacks.",
    }
};
// The NFL boards' wording where the college copy above does not hold (TeamLeaderboardTable.astro reads it first): NFL
// games have no FCS opponent, the season columns are the regular season's, and the NFL play-by-play names a receiver on
// all but about 6% of targets (nfl.defense_vs_position unattributed_target_share, 2025), not "most incompletions"
export const NFL_TEAM_METRIC_HOVER_TEXT: Record<string, Record<string, string>> = {
    "deserved-wins": {
        "paper_index_wins": "Actual wins in the games counted (deserved wins plus wins over deserved), the same games deserved wins add up over. Ties are not counted. Not ranked.",
        "paper_index_games_n": "Games counted: regular-season games with a winner where both teams ran at least 20 scrimmage snaps. Ties are not counted.",
    },
    "position-defense": {
        "wr_epa_per_play_allowed": "Opposing WRs' EPA per play against this defense: the passes thrown to them (targets naming a receiver) plus their carries. Lower is better; ranked with the lowest first.",
        "te_epa_per_play_allowed": "Opposing TEs' EPA per play against this defense: the passes thrown to them (targets naming a receiver) plus their carries. Lower is better; ranked with the lowest first.",
        "wr_yards_per_target_allowed": "Receiving yards per target to opposing WRs (an incompletion counts 0). Lower is better; ranked with the lowest first.",
        "te_yards_per_target_allowed": "Receiving yards per target to opposing TEs (an incompletion counts 0). Lower is better; ranked with the lowest first.",
    },
};

/**
 * A player-board metric: its title (the dropdown option and the table header) and,
 * for a volume count, `counting`, which makes the board sort it by value rather
 * than by its `_rank` (utils/players.ts playerBoardSort). The one list of metrics.
 */
/** `counting`: a season total with no _rank column. `rate`: a per-play/percentage metric, which the all-time boards hold to ALL_TIME_MIN_SAMPLE. */
/** `qualifiersOnly`: published with no _rank, so the board sorts it by value over the producer's qualifiers (rows with a TEPA_rank). */
export interface PlayerMetric { title: string; counting?: true; rate?: true; qualifiersOnly?: true }

export const SDV_PLAYER_METRIC_CATEGORIES: Record<string, Record<string, PlayerMetric>> = {
    "passing": {
        "dropbacks": { title: "Dropbacks", counting: true },
        "sack_adj_yards": { title: "Sack-Adj Yds" },
        "TEPA": { title: "EPA" },
        "yardsdropback": { title: "Yards/DB", rate: true },
        "EPAplay": { title: "EPA/DB", rate: true },
        "success": { title: "Pass SR%", rate: true },
    }, 
    "rushing": {
        "plays": { title: "Carries", counting: true },
        "yards": { title: "Yards" },
        "TEPA": { title: "EPA" },
        "yardsplay": { title: "Yards/Rush", rate: true },
        "EPAplay": { title: "EPA/Rush", rate: true },
        "success": { title: "Rush SR%", rate: true },
    }, 
    "receiving": {
        "comp": { title: "Catches", counting: true },
        "targets": { title: "Targets", counting: true },
        "catchpct": { title: "Catch %", rate: true },
        "yards": { title: "Yards" },
        "TEPA": { title: "EPA" },
        "yardsplay": { title: "Yards/Tgt", rate: true },
        "EPAplay": { title: "EPA/Tgt", rate: true },
        "success": { title: "Rec SR%", rate: true },
    }
};

/**
 * TFD-5g ('leaderboard-consistency', CFB season boards only): the spread of a player's per-game EPA/play, as
 * cfbfastR-cfb-data #135 publishes it on every category (null under 3 games). Only boom_rate carries a _rank; the
 * producer leaves the other four descriptive, so the board sorts them by value over its qualifiers. The glossary
 * entries (static/glossary.json, flag "leaderboard-consistency") hold the exact definitions.
 */
export const SDV_PLAYER_CONSISTENCY_METRICS: Record<string, PlayerMetric> = {
    "EPAplay_sd": { title: "Game σ", qualifiersOnly: true },
    "EPAplay_p10": { title: "Floor", qualifiersOnly: true },
    "EPAplay_p90": { title: "Ceiling", qualifiersOnly: true },
    "boom_rate": { title: "Boom %" },
    "bust_rate": { title: "Bust %", qualifiersOnly: true },
};

/** A season board's metrics: the category's own, then the consistency columns when that flag is on for the request. */
export function playerMetricsFor(category: string, consistency = false): Record<string, PlayerMetric> {
    const metrics = SDV_PLAYER_METRIC_CATEGORIES[category];
    return consistency ? { ...metrics, ...SDV_PLAYER_CONSISTENCY_METRICS } : metrics;
}

/**
 * The all-time boards' sample floor on a rate metric (Nov 17 decision on #361): each
 * player-season must clear it, on top of qualifying in its own season, so a short
 * season's EPA/play cannot top a board of full seasons. Counting and total metrics
 * (TEPA, yards) need none.
 */
export const ALL_TIME_MIN_SAMPLE: Record<string, { column: string; min: number; label: string }> = {
    passing: { column: 'dropbacks', min: 150, label: 'dropbacks' },
    rushing: { column: 'plays', min: 75, label: 'carries' },
    receiving: { column: 'targets', min: 40, label: 'targets' },
};

/**
 * The all-time board's metrics for a category. The NFL board hides Catch % until the
 * NFL 2003 receiving rows are fixed upstream (Nov 17 decision on #361); the season
 * boards keep it.
 */
export function allTimeMetrics(category: string, league: string): Record<string, PlayerMetric> {
    const metrics = SDV_PLAYER_METRIC_CATEGORIES[category] ?? {};
    if (league !== 'nfl' || category !== 'receiving') return metrics;
    const { catchpct: _hidden, ...rest } = metrics;
    return rest;
}

export const SDV_PLAYER_METRIC_FORMATTING_VALUES: Record<string, Record<string, number[]>> = {
    "passing": {
        "games": [1,2,0],
        "dropbacks": [1,2,0], // multiplier, power10, fixed
        // yards are whole counts, like carries: "1174", never "1174.0"
        "sack_adj_yards": [1,2,0],
        "TEPA": [1,2,2],
        "yardsdropback": [1,2,2],
        "EPAplay": [1,2,2],
        "success": [100,2,1],
        "boom_rate": [100,2,1],
        "bust_rate": [100,2,1],
    },
    "rushing": {
        "games": [1,2,0],
        "plays": [1,2,0],
        "yards": [1,2,0],
        "TEPA": [1,2,2],
        "yardsplay": [1,2,2],
        "EPAplay": [1,2,2],
        "success": [100,2,1],
        "boom_rate": [100,2,1],
        "bust_rate": [100,2,1],
    },
    "receiving": {
        "games": [1,2,0],
        "comp": [1,2,0],
        "targets": [1,2,0],
        "catchpct": [100,2,1],
        "yards": [1,2,0],
        "TEPA": [1,2,2],
        "yardsplay": [1,2,2],
        "EPAplay": [1,2,2],
        "success": [100,2,1],
        "boom_rate": [100,2,1],
        "bust_rate": [100,2,1],
    }
};

// Styles, not qualities: rank 1 is only the most pass-happy (or aggressive)
// offense, so these cells are never shaded on the good/bad ramp.
export const SDV_TEAM_STYLE_COLUMNS: string[] = [
    "pass_rate_off", "xpass_rate_off", "pass_oe_off", "neutral_pass_rate_off", "neutral_xpass_rate_off", "neutral_pass_oe_off",
    "fourth_decisions_off", "fourth_go_rate_off", "fourth_go_expected_off",
    // a schedule is neither good nor bad play, and pace is style
    "drivesgame_off", "def_strength_faced", "off_strength_faced",
    // the deserved-wins board: luck is not quality, so the luckiest team gets no "best" color; the other three have no
    // producer rank to shade by (SDV_TEAM_UNRANKED_COLUMNS)
    "luck_wins", "luck_z", "paper_index_wins", "deserved_wins", "paper_index_games_n",
    // the turnover-luck boards (college and NFL): the same rule, luck is not quality
    "turnover_luck", "turnover_luck_off", "turnover_luck_def",
    // the college Fourth Downs board: volume and aggressiveness are style, as on the NFL board
    "fourth_decisions", "go_rate", "fourth_model_go_rate",
];

// Team-board columns shown without a producer `_rank`. They are not offered as a sort: the table drops every row
// without a `<sort>_rank`, so sorting by one would empty the board. Their reads select no `_rank` (an unknown select
// column is a 400). paper_index_wins is a count like paper_index_games_n, and the producer ranks neither.
export const SDV_TEAM_UNRANKED_COLUMNS: string[] = ["paper_index_wins", "deserved_wins", "paper_index_games_n"];

// G25 (ACC-2026-0188): the unranked columns the site sorts and ranks itself (components/leaderboards/
// TeamLeaderboardTable.astro siteRanks): offered in the sort menu, ?sort= kept, Rk worked out from the values (ties
// share a rank). The rows are the board's default pool (the teams its first ranked column ranks), so the board holds
// the same teams whatever the sort. Games Counted stays unsortable: a count of games is not a standing.
export const SDV_TEAM_SITE_RANKED_COLUMNS: string[] = ["paper_index_wins", "deserved_wins"];

export const SDV_PLAYER_PERCENT_COLUMNS: string[] = [
    "success",
    "catchpct",
    "boom_rate",
    "bust_rate",
];

export const SDV_TEAM_PERCENT_COLUMNS: string[] = [
    // National Trends' game-ladder keys for the split rates (Akshay on #329: shown as 0.45, not 45%); the other ladder
    // rate keys (success, havoc, explosive, ...) were already here. No team_summaries column has these names.
    "pass_success", "rush_success", "pass_explosive", "rush_explosive",
    "qb_success_rate_allowed", "rb_success_rate_allowed", "wr_success_rate_allowed", "te_success_rate_allowed",
    "pass_rate_off", "xpass_rate_off", "neutral_pass_rate_off", "neutral_xpass_rate_off",
    "fourth_go_rate_off", "fourth_go_expected_off", "fourth_go_over_expected_off", "fourth_go_when_recommended_off",
    "go_rate", "fourth_model_go_rate", "go_rate_when_model_says_go", "fourth_agreement_rate", "fourth_conversion_rate", "fourth_wp_left_per_decision",
    "luck_fumble_rec_pct_off", "luck_fumble_rec_pct_def", "luck_opp_fg_pct_def",
    "series_conv_off", "series_conv_def",
    "third_down_success_off", "third_down_success_def", "red_zone_success_off", "red_zone_success_def",
    "success",
    "success_off",
    "success_def",
    "success_off_pass",
    "success_def_pass",
    "success_off_rush",
    "success_def_rush",
    "success_margin",
    "havoc",
    "havoc_off",
    "havoc_def",
    "havoc_margin",
    "play_stuffed",
    "play_stuffed_off",
    "play_stuffed_def",
    "red_zone_success",
    "red_zone_success_off",
    "red_zone_success_def",
    "early_down_success",
    "early_down_success_off",
    "early_down_success_def",
    "late_down_success",
    "late_down_success_off",
    "late_down_success_def",
    "opportunity_rate",
    "opportunity_rate_off",
    "opportunity_rate_def",
    "opportunity_run",
    "explosive",
    "explosive_pass",
    "explosive_rush",
    "explosive_off",
    "explosive_off_pass",
    "explosive_off_rush",
    "explosive_def",
    "explosive_def_pass",
    "explosive_def_rush",
    "passrate",
    "rushrate",
    "passrate_off",
    "rushrate_off",
    "passrate_def",
    "rushrate_def"
];

export const SDV_RADAR_COLUMNS: Record<string, string[]> = {
    "differential": [],
    "tendencies": [],
    "fourth-downs": [],
    "luck": [],
    "turnover-luck": [],
    "situational": [],
    "defensive": [
        "EPAplay_def",
        "early_down_EPA_def",
        "late_down_success_def",
        "third_down_distance_def",
        "EPAplay_def_rush",
        "play_stuffed_def",
        "line_yards_def",
        "opportunity_rate_def",
        "explosive_def",
        "explosive_def_pass",
        "explosive_def_rush",
        "nonExplosiveEpaPerPlay_def",
        "EPAplay_def_pass",
        "yardsplay_def_pass",
        "success_def_pass",
        "havoc_def",
    ],
    "offensive": [
        "EPAplay_off",
        "early_down_EPA_off",
        "late_down_success_off",
        "third_down_distance_off",
        "EPAplay_off_rush",
        "play_stuffed_off",
        "line_yards_off",
        "opportunity_rate_off",
        "explosive_off",
        "explosive_off_pass",
        "explosive_off_rush",
        "nonExplosiveEpaPerPlay_off",
        "EPAplay_off_pass",
        "yardsplay_off_pass",
        "success_off_pass",
        "havoc_off",
    ]
}

export const SDV_TEAM_CARD_COLUMNS: Record<string, string[]> = {
    "tendencies": [],
    "fourth-downs": [],
    "luck": [],
    "turnover-luck": [],
    "situational": [],
    "differential": [
        "available_yards_pct_margin",
        "yardsplay_margin",
        "EPAplay_margin",
        "start_position_margin",
        "EPAdrive_margin"
    ],
    "defensive": [
        "start_position_def",
        "available_yards_pct_def",
        "yardsplay_def",
        "EPAplay_def",
        "EPAdrive_def"
    ],
    "offensive": [
        "start_position_off",
        "available_yards_pct_off",
        "yardsplay_off",
        "EPAplay_off",
        "EPAdrive_off"
    ]
}

export const SDV_BASE_METRIC_TITLES: Record<string, string> = {
    // nfl team_summaries extras (generateTeamMetricTitle strips _off/_def before the lookup)
    "pass_rate": "Pass Rate",
    "xpass_rate": "Expected Pass Rate",
    "pass_oe": "Pass Rate Over Expected",
    "neutral_pass_rate": "Neutral Pass Rate",
    "neutral_xpass_rate": "Neutral Expected Pass Rate",
    "neutral_pass_oe": "Neutral Pass Rate Over Expected",
    "series_conv": "Series Conversion Rate",
    "fourth_decisions": "Fourth Down Decisions",
    "fourth_go_rate": "Fourth Down Go Rate",
    "fourth_go_expected": "Model Fourth Down Go Rate",
    "fourth_go_over_expected": "Fourth Down Go Rate Over Expected",
    "fourth_go_boost": "Average Fourth Down Boost",
    "fourth_go_when_recommended": "Went For It When Recommended",
    "luck_fumble_rec_pct": "Fumble Recovery Rate",
    "luck_opp_fg_pct": "Opponent Field Goal Percentage",
    "plays": "Total Plays",
    "playsgame": "Plays/Game",
    "passrate": "Pass %",
    "rushrate": "Rush %",
    "havoc": "Havoc %",
    "explosive": "Explosive %",
    "TEPA": "Total EPA",
    "EPAplay": "EPA/Play",
    "EPAdrive": "EPA/Drive",
    "EPAgame": "EPA/Game",
    "yards": "Total Yards",
    "yardsplay": "Yards/Play",
    "yardsgame": "Yards/Game",
    "play_stuffed": "Stuffed %",
    "drives": "Total Drives",
    "drivesgame": "Drives/Game",
    "yardsdrive": "Yards/Drive",
    "playsdrive": "Plays/Drive",
    "success": "Success %",
    "red_zone_success": "Red Zone SR%",
    "third_down_success": "3rd Down SR%",
    "third_down_distance": "Avg Distance (3rd)",
    "late_down_success": "Late Down SR%",
    "early_down_EPA": "Early Down EPA/Play",
    "start_position": "Starting Field Position",
    "nonExplosiveEpaPerPlay": "Non-Expl EPA/Play",
    "line_yards": "Line Yards/Rush",
    "opportunity_rate": "Rush Opp %",
    "total_available_yards": "Total Available Yards",
    "total_gained_yards": "Total Gained Yards",
    "available_yards_pct": "Available Yards %",
    "adj_epa": "Adj EPA/Play",
    "strength_faced": "Strength Faced",
    "EPAdropback": "EPA/Dropback",
    "EPArush": "EPA/Rush",
    "pts_per_opp": "Points/Opp",
    "pts_per_drive": "Points/Drive",
    "turnovers": "Turnovers",
    "turnover": "Turnover Margin",
}

export const SESSION_FAVORITES_DEFAULT = { teams: [], games: [] };
export const EVENT_KEY_TRENDS_METRIC_CHANGED = 'TrendsMetricChanged';

/**
 * National Trends' metrics: the dropdown's groups and short labels, and each chart and y-axis title. The keys are the
 * game-ladder sort keys, not team_summaries columns, so generateTeamMetricTitle cannot name them: it printed
 * "yardsdropback" and read Pass Expl % as "Explosive %" (Akshay's QA notes on #329). One list feeds both, so they agree.
 */
export const NATIONAL_TRENDS_METRICS: { group: 'Passing' | 'Rushing' | 'Other' | null; key: string; label: string; title: string }[] = [
    { group: null, key: 'EPAplay', label: 'EPA/Play', title: 'EPA/Play' },
    { group: null, key: 'yardsplay', label: 'Yards/Play', title: 'Yards/Play' },
    { group: null, key: 'success', label: 'SR%', title: 'Success %' },
    { group: 'Passing', key: 'dropbacks', label: 'Dropbacks', title: 'Dropbacks' },
    { group: 'Passing', key: 'EPAdropback', label: 'EPA/DB', title: 'EPA/Dropback' },
    { group: 'Passing', key: 'yardsdropback', label: 'Yards/DB', title: 'Yards/Dropback' },
    { group: 'Passing', key: 'pass_success', label: 'Pass SR%', title: 'Pass Success %' },
    { group: 'Passing', key: 'pass_explosive', label: 'Pass Expl %', title: 'Pass Explosive %' },
    { group: 'Rushing', key: 'rushes', label: 'Rush Attempts', title: 'Rush Attempts' },
    { group: 'Rushing', key: 'EPArush', label: 'EPA/Rush', title: 'EPA/Rush' },
    { group: 'Rushing', key: 'yardsrush', label: 'Yards/Rush', title: 'Yards/Rush' },
    { group: 'Rushing', key: 'rush_success', label: 'Rush SR%', title: 'Rush Success %' },
    { group: 'Rushing', key: 'rush_explosive', label: 'Rush Expl %', title: 'Rush Explosive %' },
    { group: 'Rushing', key: 'opportunity_run', label: 'Opportunity %', title: 'Rush Opportunity %' },
    { group: 'Rushing', key: 'lineyards', label: 'Line Yards', title: 'Line Yards/Rush' },
    { group: 'Rushing', key: 'play_stuffed', label: 'Stuffed %', title: 'Stuffed %' },
    { group: 'Other', key: 'havoc', label: 'Havoc %', title: 'Havoc %' },
    { group: 'Other', key: 'explosive', label: 'Explosive %', title: 'Explosive %' },
    { group: 'Other', key: 'nonExplosiveEpaPerPlay', label: 'Non-Expl EPA/Play', title: 'Non-Expl EPA/Play' },
    { group: 'Other', key: 'early_down_EPA', label: 'Early Downs EPA/Play', title: 'Early Down EPA/Play' },
    { group: 'Other', key: 'early_down_success', label: 'Early Downs SR%', title: 'Early Down SR%' },
    { group: 'Other', key: 'late_down_success', label: 'Late Downs SR%', title: 'Late Down SR%' },
    { group: 'Other', key: 'third_down_distance', label: 'Avg Distance (3rd)', title: 'Avg Distance (3rd)' },
    { group: 'Other', key: 'red_zone_success', label: 'Red Zone SR%', title: 'Red Zone SR%' },
    { group: 'Other', key: 'GEI', label: 'Game Excitement Index (GEI)', title: 'Game Excitement Index (GEI)' },
];

/**
 * G1 ('quarter-heat-matrix'): the Team Stats "By period" matrix's rows, in display order (utils/periodMatrix.ts).
 * `teamKey` is the row's owner: `def_pos_team` for the defense's own havoc (higher is better for the defense).
 * `lowerIsBetter` flips the margin's sign. `format` is how a cell prints: 'rate' a 0-1 rate as a whole percentage,
 * 'decimal' two places. A row whose key no window's rows carry is left out of the matrix, never zero-filled.
 */
export interface PeriodMatrixRowSpec {
    key: string;
    section: 'team' | 'situational' | 'drives' | 'defensive';
    teamKey: 'pos_team' | 'def_pos_team';
    label: string;
    format: 'rate' | 'decimal';
    lowerIsBetter?: boolean;
}
export const PERIOD_MATRIX_ROWS: PeriodMatrixRowSpec[] = [
    { key: 'team.EPA_per_play', section: 'team', teamKey: 'pos_team', label: 'EPA/Play', format: 'decimal' },
    { key: 'situational.EPA_success_rate', section: 'situational', teamKey: 'pos_team', label: 'Success Rate', format: 'rate' },
    { key: 'team.EPA_explosive_rate', section: 'team', teamKey: 'pos_team', label: 'Explosive Rate', format: 'rate' },
    { key: 'team.yards_per_play', section: 'team', teamKey: 'pos_team', label: 'Yards/Play', format: 'decimal' },
    { key: 'team.EPA_passing_per_play', section: 'team', teamKey: 'pos_team', label: 'Pass EPA/Play', format: 'decimal' },
    { key: 'team.EPA_rushing_per_play', section: 'team', teamKey: 'pos_team', label: 'Rush EPA/Play', format: 'decimal' },
    { key: 'defensive.havoc_total_rate', section: 'defensive', teamKey: 'def_pos_team', label: 'Havoc Rate', format: 'rate' },
    { key: 'drives.avg_start_ep', section: 'drives', teamKey: 'pos_team', label: 'Drive Start EP', format: 'decimal' },
];
