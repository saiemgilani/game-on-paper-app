/**
 * The published results of the play-by-play checks (ACC-2026-0487, 'data-checks'), as the Data & Sources page shows them.
 * The checks are sportsdataverse-py's (`sportsdataverse.validation`); each season build runs them on every game and
 * publishes a summary beside the per-game results. Pure, so vitest runs it on the captured files.
 */
import { freshnessStamp, type FreshnessStamp } from './freshness';

export type CheckedLeague = 'cfb' | 'nfl';

/** The fields read from `espn_{league}_qa_{season}_summary.json`. */
export interface CheckSummary {
    league: CheckedLeague
    season: number
    /** "2026-12-24 09:55:11 UTC" */
    built_at: string
    games: number
    /** games that failed no check; a warning does not count against a game */
    games_error_free: number
    /** games each rule fired in, warnings included */
    counts_by_rule: Record<string, number>
}

export interface DataChecks {
    season: number
    games: number
    passed: number
    /** share of games that passed, whole percent, rounded down so only a clean season reads 100 */
    passedPct: number
    checkedAt: FreshnessStamp | null
    problems: { label: string; games: number; pct: string }[]
    resultsUrl: string
}

const RELEASES = 'https://github.com/sportsdataverse/sportsdataverse-data/releases';
export const summaryUrl = (league: CheckedLeague, season: number) =>
    `${RELEASES}/download/espn_${league}_qa/espn_${league}_qa_${season}_summary.json`;

/**
 * What each failed check found, in a reader's words. Only the rules that fail a game are here: `counts_by_rule` also
 * counts warnings, which fire in most games and fail none, so a rule without a line here is never shown as a problem.
 * test/dataChecks.test.ts holds the counts to the per-game failures.
 */
const PROBLEMS: Record<string, string> = {
    'score.monotone': "A team's score went down from one play to the next",
    'score.delta_value': 'One play changed the score by an impossible amount',
    'score.final_matches_header': "The last play's score didn't match the final score",
    'poss.offense_matches_drive_team': "A play's offense wasn't the team credited with the drive",
    'poss.offense_constant_within_drive': 'The offense changed in the middle of a drive',
    'poss.punt_changes_possession': 'The punting team had the ball on the play after a punt',
    'poss.kickoff_receiver_gets_ball': "The receiving team didn't have the ball after a kickoff",
    'plays.unexplained_drop': 'A play in the feed was missing from our data',
    'plays.duplicate_ids': 'A play was in our data twice',
    'plays.rows_not_in_raw': "Our data had a play that isn't in the feed",
    'flags.completion_on_incomplete_text': 'A pass described as incomplete was counted as complete',
    'flags.completion_without_attempt': "A completed pass wasn't counted as an attempt",
    'flags.sack_counted_as_pass_attempt': 'A sack was counted as a pass attempt',
    'flags.sack_type_without_sack': "A sack wasn't marked as a sack",
    'flags.sack_not_pass': "A sack wasn't counted as a dropback",
    'flags.int_without_pass': "An interception wasn't marked as a pass",
    'flags.pass_type_without_pass': "A pass play wasn't marked as a pass",
    'flags.rush_type_without_rush': "A run wasn't marked as a run",
    'flags.rush_and_pass': 'A play was marked as both a run and a pass',
    'flags.rush_td_and_pass_td': 'A touchdown was marked as both a run and a pass',
    'flags.offense_td_flag_on_return_td': 'A return touchdown was credited to the offense',
    'flags.no_play_yardage_credited': 'A play wiped out by a penalty was credited with yards',
    'flags.punt_type_without_punt': "A punt wasn't marked as a punt",
    'flags.kickoff_type_without_kickoff': "A kickoff wasn't marked as a kickoff",
    'flags.fg_type_without_fg_attempt': "A field goal try wasn't marked as one",
    'flags.fg_relabeled_extra_point': 'A field goal was marked as an extra point',
    'type.null_id': 'A play had no play type',
    'ytg.start_range': 'A play started at an impossible yard line',
    'ytg.end_range': 'A play ended at an impossible yard line',
    'ytg.scrimmage_start_1_99': 'A play from scrimmage started on or past a goal line',
    'down.scrimmage_down_1_4': 'A play from scrimmage had no down',
    'down.distance_le_ytg': 'The first-down line was past the goal line',
    'timeouts.range': 'A team had an impossible number of timeouts',
    'timeouts.range_overtime': 'A team had an impossible number of timeouts in overtime',
    'timeouts.increase_within_half': 'A team gained a timeout in the middle of a half',
    'timeouts.second_half_reset': "A team didn't start the second half with three timeouts",
    'timeouts.timeout_row_charged_both': 'One timeout was charged to both teams',
    'timeouts.charged_on_non_timeout_row': 'A team lost a timeout on a play without one',
    'ep.start_range': 'Expected points were outside the possible range before a play',
    'ep.end_range_non_scoring': 'Expected points were outside the possible range after a play',
    'ep.offense_td_end_not_realized': "A touchdown's expected points weren't its real points",
    'ep.offense_td_pat_in_text_unresolved': "A touchdown's expected points left out the try that followed",
    'ep.offense_td_failed_try_scored_as_made': 'A failed try was valued as a good one',
    'box.team_totals_match_plays': "A team's box score total didn't match its plays",
    'box.player_sums_match_team': "A team's players didn't add up to its total",
    'box.rates_recompute_from_counts': "A rate in the box score didn't match its own counts",
    'box.sections_mirror_off_def': "One team's offense didn't match the other team's defense in the box score",
    'box.turnovers_match_flags': "The box score's turnovers didn't match the plays",
    'box.drives_match_drive_rows': "The box score's drives didn't match the plays",
    'box.usage_shares_sum_to_one': "A team's usage shares didn't add up to 100%",
    'box.team_ids_in_game': "The box score had a team that wasn't in the game",
    'epa.team_sum_matches_box': "A team's plays didn't add up to its box score EPA",
    'wp.home_wp_after_complemented': 'Win probability was given to the wrong team on a play',
    'wp.final_home_wp_matches_result': "The last win probability didn't match the result",
};
/** Rules that fail a game in one league and only warn in the other (sportsdataverse-py's RULE_SCOPE). */
const LEAGUE_PROBLEMS: Record<CheckedLeague, Record<string, string>> = {
    cfb: { 'ytg.td_start_eq_yards_gained': "A touchdown's yards didn't match its distance from the goal line" },
    nfl: {
        'ytg.start_matches_down_distance_text': "A play's starting yard line didn't match ESPN's",
        'down.scrimmage_distance_ge_1': 'A play from scrimmage had no distance to the first-down line',
    },
};
const SHOWN = 5;

export function problemLabel(league: CheckedLeague, rule: string): string | undefined {
    for (const labels of [LEAGUE_PROBLEMS[league], PROBLEMS]) if (Object.hasOwn(labels, rule)) return labels[rule];
}

const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

export function isCheckSummary(value: unknown, league: CheckedLeague, season: number): value is CheckSummary {
    if (!value || typeof value !== 'object') return false;
    const s = value as Partial<CheckSummary>;
    return s.league === league && s.season === season && typeof s.built_at === 'string'
        && isCount(s.games) && isCount(s.games_error_free) && s.games_error_free <= s.games
        && !!s.counts_by_rule && typeof s.counts_by_rule === 'object'
        && Object.values(s.counts_by_rule).every(n => isCount(n) && n <= s.games!);
}

/** What the page shows of a summary; null before the season's first game is checked. */
export function dataChecks(s: CheckSummary): DataChecks | null {
    if (!s.games) return null;
    return {
        season: s.season,
        games: s.games,
        passed: s.games_error_free,
        passedPct: Math.floor((100 * s.games_error_free) / s.games),
        checkedAt: freshnessStamp(s.built_at.replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC$/, '$1T$2Z')),
        problems: Object.entries(s.counts_by_rule)
            .flatMap(([rule, games]) => {
                const label = problemLabel(s.league, rule);
                return label && games ? [{ label, games, pct: `${((100 * games) / s.games).toFixed(1)}%` }] : [];
            })
            .sort((a, b) => b.games - a.games || a.label.localeCompare(b.label))
            .slice(0, SHOWN),
        resultsUrl: `${RELEASES}/tag/espn_${s.league}_qa`,
    };
}
