/**
 * The basketball leaderboards' pure steps (BB-G8, behind 'bball-leaderboards-v2'): the URL controls, the column registry
 * and the one function that turns a row into the number a cell shows. The POE board can express the producer's
 * total per 100 shots and in standard deviations. Ranks and percentiles always come from the producer.
 *
 * Spec §4.3 lists three bugs a basis toggle must not have. Each is closed by construction here, and tested:
 * - an unknown basis never falls through: parseControls whitelists it against the bases the board ships and says so
 *   (`fallback`) when it picks the default instead;
 * - the sort uses the number shown: sortRows orders by shown(), the function the template prints;
 * - a percentile is the shown column's own: a cell reads `<col>_pct` of the column its basis resolved to, never another
 *   basis's, so a basis the producer ranks no percentile for shows none.
 * The producer ships one column per basis, so GOP never converts: a basis with no column for a metric is a dash.
 */
import type { BasketballLeague } from './league';
import { SUM_HOVER, SUM_LABEL } from './lineupSum';
import { numberOrNull } from './misc';
import { poeStats } from './shotQuality';
import { unitSizes, type UnitSize } from './unitSizes';

export const BOARDS = ['impact', 'teams', 'lineups', 'value', 'poe'] as const;
export type Board = (typeof BOARDS)[number];
// the Header's Leaderboards menu names (basketball/config.ts BASKETBALL_NAV), so a board's tab reads as the entry that led to it
export const BOARD_LABEL: Record<Board, string> = { impact: 'Impact (RAPM, SPM, BPM)', teams: 'Teams', lineups: 'Lineups', value: 'Wins Above Replacement', poe: 'Shot Making' };
/**
 * The board's label for a league: college impact is RAPM alone (IMPACT_COLLEGE), so it doesn't promise SPM and BPM; the
 * pros' board without Plus once 'gop-plus' launched (`bpmOnly`) is BPM alone.
 */
export const boardLabel = (b: Board, pro: boolean, bpmOnly = false): string =>
    (b !== 'impact' ? BOARD_LABEL[b] : !pro ? 'Impact (RAPM)' : bpmOnly ? 'Impact (BPM)' : BOARD_LABEL[b]);
/** BB-G27's boards, behind 'bball-war-boards': WAR / VORP (sdv-db player_war) and points over expected (shot_quality_season). */
export const WAR_BOARDS: readonly Board[] = ['value', 'poe'];
/** The boards a request offers: BB-G8's three, plus BB-G27's two with 'bball-war-boards' on. */
export const boardsFor = (war: boolean): Board[] => BOARDS.filter((b) => war || !WAR_BOARDS.includes(b));

export const BASES = ['pergame', 'per75', 'per100', 'totals'] as const;
export type Basis = (typeof BASES)[number];
export const BASIS_LABEL: Record<Basis, string> = { pergame: 'Per game', per75: 'Per 75 possessions', per100: 'Per 100 possessions', totals: 'Totals' };

export const VIEWS = ['values', 'percentiles'] as const;
export type View = (typeof VIEWS)[number];

export const TEAM_GROUPS = ['ratings', 'factors', 'strength', 'flow'] as const;
export type TeamGroup = (typeof TEAM_GROUPS)[number];
export const TEAM_GROUP_LABEL: Record<TeamGroup, string> = { ratings: 'Ratings', factors: 'Four factors', strength: 'Team strength', flow: 'Game flow' };

/**
 * The Impact board's column sets: every impact measure, or (NBA only, the one league current_impact covers) Season vs
 * Current impact (#463 Q18): the season's prior-informed RAPM beside his expected impact as of the latest weekly date.
 * Season vs Current is a Plus view once 'gop-plus' launches (utils/plus.ts isBasketballPlusPage).
 */
export const IMPACT_VIEWS = ['measures', 'current'] as const;
export type ImpactView = (typeof IMPACT_VIEWS)[number];
export const IMPACT_VIEW_LABEL: Record<ImpactView, string> = { measures: 'All measures', current: 'Season vs Current' };
/** Season vs Current: the NBA's, and the WNBA's with 'wnba-current-impact' on (`wnbaCurrent`, NM-0407). */
export const impactViewsFor = (league: BasketballLeague, wnbaCurrent = false): readonly ImpactView[] => (league === 'nba' || (league === 'wnba' && wnbaCurrent) ? IMPACT_VIEWS : ['measures']);

export type { UnitSize };

export type Fmt = 'int' | 'dec1' | 'dec2' | 'signed1' | 'signed2' | 'pct' | 'rate3' | 'secs' | 'ppts';

/** One column. `src` is the producer column: one name for a rate (every basis shows it), or one per basis for a count. */
export interface Col {
    key: string;
    label: string | Partial<Record<Basis, string>>;
    hover: string;
    /** the two-row header's group; consecutive columns with the same group share a cell */
    group?: string;
    src: string | Partial<Record<Basis, string>>;
    fmt: Fmt;
    /** A display scale of the producer's unrounded total on the shot making board. */
    poeScale?: 'per100' | 'z' | 'spread';
    /** lower is better (DRtg, turnovers): the values sort is ascending, so the best comes first either way */
    lowerBetter?: true;
    /** neither end is better (pace): never shaded */
    noShade?: true;
}

/** A board (or the teams board's column group): its columns, its default sort and the producer rank that marks a qualifier. */
export interface BoardSpec {
    cols: readonly Col[];
    defaultSort: string;
    defaultBasis: Basis;
    /** the producer `_rank` column whose presence marks a qualifier; null: the board's own gate (`gate`, else impact's). `rankedSpec` drops it for a season the producer has not ranked */
    qualifiedBy: string | null;
    /** BB-G27: the board's own gate when it is not impact's offensive possessions: a sample column and its per-league floor */
    gate?: { col: string; min: Record<BasketballLeague, number> };
}

const C = (key: string, label: Col['label'], hover: string, src: Col['src'], fmt: Fmt, extra: Partial<Col> = {}): Col => ({ key, label, hover, src, fmt, ...extra });

const IMPACT_PRO: readonly Col[] = [
    C('gp', 'GP', 'Games played', 'gp', 'int', { group: 'Sample' }),
    C('min', 'MIN', 'Minutes', 'min', 'int', { group: 'Sample' }),
    C('off_poss', 'O-Poss', 'Offensive possessions on the floor', 'off_poss', 'int', { group: 'Sample' }),
    C('def_poss', 'D-Poss', 'Defensive possessions on the floor', 'def_poss', 'int', { group: 'Sample' }),
    C('o_rapm', 'O', 'Offensive RAPM: regularized adjusted plus-minus on team scoring, per 100 possessions', 'o_rapm', 'signed1', { group: 'RAPM' }),
    C('d_rapm', 'D', 'Defensive RAPM, per 100 possessions (positive is better)', 'd_rapm', 'signed1', { group: 'RAPM' }),
    C('rapm', 'Net', 'RAPM, per 100 possessions', 'rapm', 'signed1', { group: 'RAPM' }),
    C('adj_rapm', 'Adj.', 'RAPM shrunk toward a box-score prior, per 100 possessions (net only)', 'adj_rapm', 'signed1', { group: 'RAPM' }),
    C('ospm', 'O', 'Offensive statistical plus-minus, per 100 possessions', 'ospm', 'signed1', { group: 'SPM' }),
    C('dspm', 'D', 'Defensive statistical plus-minus, per 100 possessions', 'dspm', 'signed1', { group: 'SPM' }),
    C('spm', 'Net', 'Statistical plus-minus: box-score features fit to the season’s RAPM, per 100 possessions', 'spm', 'signed1', { group: 'SPM' }),
    C('obpm', 'O', 'Offensive box plus-minus, per 100 possessions', 'obpm', 'signed1', { group: 'BPM' }),
    C('dbpm', 'D', 'Defensive box plus-minus, per 100 possessions', 'dbpm', 'signed1', { group: 'BPM' }),
    C('bpm', 'Net', 'Box plus-minus, per 100 possessions', 'bpm', 'signed1', { group: 'BPM' }),
    C('boban', 'BOBAN', 'Bayesian Online Box-Augmented Net: a filtered estimate of current skill, per 100 possessions', 'boban_filtered_skill', 'signed1'),
    C('war', 'WAR', 'Wins above replacement, season total', 'war', 'dec1'),
];
// Season impact is player_impact's reml_rapm trio (BB-D38), Current impact current_impact's (BB-D39), joined by player id
// Without Plus once 'gop-plus' launches (owner 2026-12-11, NM-0374: "BPM free, rest Plus"): the sample and BPM alone
const IMPACT_BPM: readonly Col[] = IMPACT_PRO.filter((c) => c.group === 'Sample' || c.group === 'BPM');
const IMPACT_CURRENT: readonly Col[] = [
    C('gp', 'GP', 'Games played', 'gp', 'int', { group: 'Sample' }),
    C('off_poss', 'O-Poss', 'Offensive possessions on the floor', 'off_poss', 'int', { group: 'Sample' }),
    C('def_poss', 'D-Poss', 'Defensive possessions on the floor', 'def_poss', 'int', { group: 'Sample' }),
    C('season_o', 'O', 'Season impact, offense: the regular season’s plus-minus impact shrunk toward the player’s box-score prior, per 100 possessions', 'o_reml_rapm', 'signed1', { group: 'Season impact' }),
    C('season_d', 'D', 'Season impact, defense, per 100 possessions (positive is better)', 'd_reml_rapm', 'signed1', { group: 'Season impact' }),
    C('season', 'Net', 'Season impact: credit for what happened this season, per 100 possessions', 'reml_rapm', 'signed1', { group: 'Season impact' }),
    C('current_o', 'O', 'Current impact, offense: the player’s expected impact going forward, from games before the date in the caption, per 100 possessions', 'o_current_impact', 'signed1', { group: 'Current impact' }),
    C('current_d', 'D', 'Current impact, defense, per 100 possessions (positive is better)', 'd_current_impact', 'signed1', { group: 'Current impact' }),
    C('current', 'Net', 'Current impact: the same prior, updated by how the player has played against it, older games counting less, per 100 possessions', 'current_impact', 'signed1', { group: 'Current impact' }),
];
const IMPACT_COLLEGE: readonly Col[] = [
    C('off_poss', 'O-Poss', 'Offensive possessions on the floor', 'off_poss', 'int', { group: 'Sample' }),
    C('def_poss', 'D-Poss', 'Defensive possessions on the floor', 'def_poss', 'int', { group: 'Sample' }),
    C('o_rapm', 'O', 'Offensive RAPM, per 100 possessions', 'orapm', 'signed1', { group: 'RAPM' }),
    C('d_rapm', 'D', 'Defensive RAPM, per 100 possessions (positive is better)', 'drapm', 'signed1', { group: 'RAPM' }),
    C('rapm', 'Net', 'RAPM, per 100 possessions', 'rapm_net', 'signed1', { group: 'RAPM' }),
];

/**
 * NM-0885: the one-season RAPM columns whose top 25 mostly can't be shown to be better than average, and how many of the 25
 * can, in the median of five seasons, once the number of players looked at is allowed for (10% false discovery rate). The
 * others are unproven from one season, not shown to be ordinary, so the note must not call them average. Measured in
 * sportsdataverse-py `tools/models/leaderboard_discoveries` (2026-12-26), which says a board needs a caution when fewer
 * than half survive. The boards that passed (NBA and men's offense, men's net, every women's college one) carry none.
 */
const UNPROVEN_TOP: Partial<Record<BasketballLeague, { seasons: string; clear: Partial<Record<string, number>> }>> = {
    nba: { seasons: '2009 to 2013', clear: { d_rapm: 2, rapm: 7 } },
    wnba: { seasons: '2009 to 2013', clear: { o_rapm: 3, d_rapm: 0, rapm: 0 } },
    mbb: { seasons: '2022 to 2026', clear: { d_rapm: 2 } },
};
/** The caution above the Impact board while it is sorted by one of those columns; null on every other board and sort. */
export function luckNote(board: Board, league: BasketballLeague, sort: string): string | null {
    const found = board === 'impact' ? UNPROVEN_TOP[league] : undefined;
    const clear = found?.clear[sort];
    if (found == null || clear == null) return null;
    return `One season can’t settle this order: in five seasons tested (${found.seasons}), typically ${clear === 0 ? 'none' : `only ${clear}`} of the top 25 could be told apart from an average player.`;
}

/**
 * BB-G27: WAR and VORP from sdv-db's player_war (BB-D26). WAR is never shown without its 90% interval: Low and High sit
 * next to it. The pros add each source's WAR (the headline is their mean); college is box BPM alone.
 */
const VALUE: readonly Col[] = [
    C('min', 'MIN', 'Minutes', 'min', 'int', { group: 'Sample' }),
    C('poss', 'Poss', 'On-court possessions (offensive plus defensive, over 2)', 'poss', 'int', { group: 'Sample' }),
    C('rating', 'Rating', 'Points per 100 possessions above a league-average player, anchored to the player’s team', 'rating', 'signed1', { group: 'Value' }),
    C('vorp', 'VORP', 'Value over replacement player (Basketball-Reference’s scale): a season one point per 100 above replacement is 1', 'vorp', 'dec1', { group: 'Value' }),
    C('war', 'WAR', 'Wins above replacement, season total', 'war', 'dec1', { group: 'Value' }),
    C('war_lo', 'Low', 'The low end of WAR’s 90% interval (a bootstrap over each team’s games)', 'war_lo', 'dec1', { group: 'WAR 90% interval', noShade: true }),
    C('war_hi', 'High', 'The high end of WAR’s 90% interval', 'war_hi', 'dec1', { group: 'WAR 90% interval', noShade: true }),
];
const VALUE_PRO: readonly Col[] = [
    ...VALUE,
    C('war_bpm', 'BPM', 'WAR from box plus-minus alone', 'war_bpm', 'dec1', { group: 'WAR by source', noShade: true }),
    C('war_rapm', 'RAPM', 'WAR from RAPM alone', 'war_rapm', 'dec1', { group: 'WAR by source', noShade: true }),
    C('war_boban', 'BOBAN', 'WAR from BOBAN alone', 'war_boban', 'dec1', { group: 'WAR by source', noShade: true }),
];
/** BB-G27: points over expected from sdv-db's shot_quality_season (BB-D9), one row per player and team. Field goals only. */
const POE: readonly Col[] = [
    C('games', 'GP', 'Games with a field-goal attempt', 'games', 'int', { group: 'Sample' }),
    C('attempts', 'FGA', 'Field-goal attempts', 'attempts', 'int', { group: 'Sample' }),
    // Empty sources keep these display scales out of the Data API select and percentile lookups.
    C('poe_per_100', 'POE/100', 'Points over expected per 100 field-goal attempts', {}, 'signed1', { group: 'Shot making', noShade: true, poeScale: 'per100' }),
    C('poe_z', 'z-score', 'How many standard deviations above or below expected', {}, 'signed2', { group: 'Shot making', noShade: true, poeScale: 'z' }),
    C('pts', 'PTS', 'Points from field goals', 'pts', 'int', { group: 'Points' }),
    C('xpts', 'xPTS', 'Expected points: each shot’s make chance times its value, summed', 'xpts', 'dec1', { group: 'Points' }),
    C('poe', 'POE', 'Points over expected: PTS minus xPTS', 'poe', 'signed1', { group: 'Points' }),
    C('poe_se', 'Typical swing (pts)', 'Typical shooting variation in total points from makes and misses alone', 'poe_se', 'dec1', { group: 'Points', noShade: true, poeScale: 'spread' }),
    C('xpps', 'xPTS/FGA', 'Expected points per shot: shot quality', 'xpps', 'dec2', { group: 'Per shot' }),
    C('fg_pct_oe', 'FG% OE', 'Field-goal percentage over expected: shot making', 'fg_pct_oe', 'ppts', { group: 'Per shot' }),
];
/** BB-G27's POE gate: about 4 FGA a game over a season (WAR's is impact's possessions gate, IMPACT_QUALIFIED_POSS). */
export const POE_QUALIFIED_FGA: Record<BasketballLeague, number> = { nba: 300, wnba: 150, mbb: 125, wbb: 125 };
/** The lineup board's gate, in offensive plus defensive possessions (`net_rtg_n`): the producer's own `min_poss` (sdv-py lineup_seasons). */
export const LINEUP_QUALIFIED_POSS: Record<BasketballLeague, number> = { nba: 400, wnba: 200, mbb: 200, wbb: 200 };

const RATINGS: readonly Col[] = [
    C('games', 'GP', 'Games rated', 'games', 'int', { group: 'Sample' }),
    C('off', { pergame: 'Pts', per75: 'Pts', per100: 'ORtg', totals: 'Pts' }, 'Points scored: per game, per 75 possessions, per 100 (ORtg) or the season total', { pergame: 'pts_pg', per75: 'pts_per75', per100: 'off_rtg', totals: 'pts' }, 'dec1', { group: 'Scoring' }),
    C('def', { pergame: 'Opp Pts', per75: 'Opp Pts', per100: 'DRtg', totals: 'Opp Pts' }, 'Points allowed: per game, per 75 possessions, per 100 (DRtg) or the season total', { pergame: 'opp_pts_pg', per75: 'opp_pts_per75', per100: 'def_rtg', totals: 'opp_pts' }, 'dec1', { group: 'Scoring', lowerBetter: true }),
    C('net', { pergame: '+/-', per75: '+/-', per100: 'Net', totals: '+/-' }, 'Point margin: per game, per 75 possessions, per 100 (Net) or the season total', { pergame: 'plus_minus_pg', per75: 'plus_minus_per75', per100: 'net_rtg', totals: 'plus_minus' }, 'signed1', { group: 'Scoring' }),
    C('pace', 'Pace', 'Possessions per 48 minutes (40 in the WNBA and college)', 'pace', 'dec1', { noShade: true }),
];
const pctCol = (key: string, label: string, hover: string, group: string, lowerBetter = false) =>
    C(key, label, hover, key, key.endsWith('ft_rate') ? 'rate3' : 'pct', { group, ...(lowerBetter ? { lowerBetter: true as const } : {}) });
const FACTORS: readonly Col[] = [
    C('games', 'GP', 'Games rated', 'games', 'int', { group: 'Sample' }),
    pctCol('efg_pct', 'eFG%', 'Effective field-goal percentage', 'Offense'),
    pctCol('tov_pct', 'TOV%', 'Turnovers per possession', 'Offense', true),
    pctCol('orb_pct', 'ORB%', 'Offensive rebounds over chances', 'Offense'),
    pctCol('ft_rate', 'FTr', 'Free-throw attempts per field-goal attempt', 'Offense'),
    pctCol('opp_efg_pct', 'eFG%', 'Opponents’ effective field-goal percentage', 'Defense', true),
    pctCol('opp_tov_pct', 'TOV%', 'Opponents’ turnovers per possession', 'Defense'),
    pctCol('opp_orb_pct', 'ORB%', 'Opponents’ offensive rebounds over chances', 'Defense', true),
    pctCol('opp_ft_rate', 'FTr', 'Opponents’ free-throw attempts per field-goal attempt', 'Defense', true),
];
const STRENGTH: readonly Col[] = [
    C('games', 'GP', 'Games', 'games', 'int', { group: 'Sample' }),
    C('wins', 'W', 'Wins', 'wins', 'int', { group: 'Sample' }),
    C('adj_off', 'Adj. O', 'Opponent-adjusted points per 100 possessions', 'adj_off_rtg', 'dec1', { group: 'Adjusted' }),
    C('adj_def', 'Adj. D', 'Opponent-adjusted points allowed per 100 possessions', 'adj_def_rtg', 'dec1', { group: 'Adjusted', lowerBetter: true }),
    C('adj_net', 'Adj. Net', 'Opponent-adjusted net rating', 'adj_net_rtg', 'signed2', { group: 'Adjusted' }),
    C('sos', 'SOS', 'Strength of schedule: the opponents’ mean adjusted net, one weight per game', 'sos', 'signed2'),
    C('sov', 'SOV', 'Strength of victory: the same mean over the wins only', 'sov', 'signed2'),
];
const FLOW: readonly Col[] = [
    C('games', 'GP', 'Games', 'games', 'int', { group: 'Sample' }),
    C('avg_margin', 'Margin', 'Average score margin over game time', 'avg_margin', 'signed1', { group: 'Control' }),
    C('avg_wp', 'WP', 'Average win probability over game time', 'avg_wp', 'pct', { group: 'Control' }),
    C('lead_pct', 'Lead %', 'Share of game time leading', 'lead_pct', 'pct', { group: 'Control' }),
    C('runs', '10-0 runs', '10-0 runs: per game or the season total', { pergame: 'runs_10_pg', totals: 'runs_10' }, 'dec2', { group: 'Runs' }),
    C('opp_runs', 'Opp 10-0', 'Opponents’ 10-0 runs: per game or the season total', { pergame: 'opp_runs_10_pg', totals: 'opp_runs_10' }, 'dec2', { group: 'Runs', lowerBetter: true }),
    C('drought', 'Drought', 'Average longest scoring drought, in seconds', 'avg_longest_drought_sec', 'secs', { group: 'Runs', lowerBetter: true }),
    C('stop_pct', 'Stop %', 'Stops over defensive possessions', 'stop_pct', 'pct', { group: 'Stops' }),
    C('kills', 'Kills', 'Three stops in a row: per game, per 75 or 100 defensive possessions, or the season total', { pergame: 'kills_pg', per75: 'kills_per75', per100: 'kills_per_100', totals: 'kills' }, 'dec2', { group: 'Stops' }),
    C('double_kills', 'Dbl kills', 'Six stops in a row: per game or the season total', { pergame: 'double_kills_pg', totals: 'double_kills' }, 'dec2', { group: 'Stops' }),
];
const LINEUPS: readonly Col[] = [
    C('minutes', 'MIN', 'Minutes together', 'minutes', 'int', { group: 'Sample' }),
    C('poss', 'Poss', 'Offensive possessions the unit started', 'poss', 'int', { group: 'Sample' }),
    // a lineup has no per-game basis: a unit plays a few minutes of many games
    C('off', { per75: 'Pts', per100: 'ORtg', totals: 'Pts' }, 'Points scored: per 75 possessions, per 100 (ORtg) or the total', { per75: 'pts_per75', per100: 'off_rtg', totals: 'pts' }, 'dec1', { group: 'Scoring' }),
    C('def', { per75: 'Opp Pts', per100: 'DRtg', totals: 'Opp Pts' }, 'Points allowed: per 75 possessions, per 100 (DRtg) or the total', { per75: 'opp_pts_per75', per100: 'def_rtg', totals: 'opp_pts' }, 'dec1', { group: 'Scoring', lowerBetter: true }),
    C('net', { per75: '+/-', per100: 'Net', totals: '+/-' }, 'Point margin: per 75 possessions, per 100 (Net) or the total (+/-)', { per75: 'plus_minus_per75', per100: 'net_rtg', totals: 'plus_minus' }, 'signed1', { group: 'Scoring' }),
    pctCol('efg_pct', 'eFG%', 'Effective field-goal percentage', 'Offense'),
    pctCol('tov_pct', 'TOV%', 'Turnovers per possession', 'Offense', true),
    pctCol('orb_pct', 'ORB%', 'Offensive rebounds over chances', 'Offense'),
    pctCol('ft_rate', 'FTr', 'Free-throw attempts per field-goal attempt', 'Offense'),
    pctCol('opp_efg_pct', 'eFG%', 'Opponents’ effective field-goal percentage', 'Defense', true),
    pctCol('opp_tov_pct', 'TOV%', 'Opponents’ turnovers per possession', 'Defense'),
    pctCol('opp_orb_pct', 'ORB%', 'Opponents’ offensive rebounds over chances', 'Defense', true),
    pctCol('opp_ft_rate', 'FTr', 'Opponents’ free-throw attempts per field-goal attempt', 'Defense', true),
];

/** The fives' Players column ('bball-lineup-sum', utils/lineupSum.ts): added up on the page, so it has no producer rank or shade, and only as values. */
export const SUM_KEY = 'players';
export const SUM_COL: Col = C(SUM_KEY, SUM_LABEL, SUM_HOVER, 'players_sum', 'signed1', { group: 'Scoring', noShade: true });
/** The lineup board with that column after the net. */
export const withSum = (spec: BoardSpec): BoardSpec => ({ ...spec, cols: spec.cols.flatMap((c) => (c.key === 'net' ? [c, SUM_COL] : [c])) });

const TEAM_SPECS: Record<TeamGroup, BoardSpec> = {
    ratings: { cols: RATINGS, defaultSort: 'net', defaultBasis: 'per100', qualifiedBy: 'net_rtg_rank' },
    factors: { cols: FACTORS, defaultSort: 'efg_pct', defaultBasis: 'per100', qualifiedBy: 'efg_pct_rank' },
    strength: { cols: STRENGTH, defaultSort: 'adj_net', defaultBasis: 'per100', qualifiedBy: 'adj_net_rtg_rank' },
    flow: { cols: FLOW, defaultSort: 'avg_margin', defaultBasis: 'pergame', qualifiedBy: 'avg_margin_rank' },
};

/**
 * The board's spec: the league and `impact` pick the impact columns, the group the teams columns. The impact board keeps
 * player_impact's WAR with 'bball-war-boards' on too (review answer Q41 B): the WAR board shows player_war's beside it.
 * `bpmOnly` (a viewer without Plus once 'gop-plus' launched): the pros' impact board is the sample and BPM alone.
 */
export function boardSpec(board: Board, league: BasketballLeague, group: TeamGroup, impact: ImpactView = 'measures', bpmOnly = false): BoardSpec {
    if (board === 'teams') return TEAM_SPECS[group];
    // not the producer's net_rtg_rank: it ranks a unit of five only past its rating gate (2,000 possessions in the NBA) and only
    // when ten units of that size get there, so the NBA's fives had no rank in 2024-25, 2025-26 or 2026-27 and the board was empty
    if (board === 'lineups') return { cols: LINEUPS, defaultSort: 'net', defaultBasis: 'per100', qualifiedBy: null, gate: { col: 'net_rtg_n', min: LINEUP_QUALIFIED_POSS } };
    const pro = league === 'nba' || league === 'wnba';
    // season totals beside per-100 rates: one basis, and a qualifier is the board's own gate
    if (board === 'value') return { cols: pro ? VALUE_PRO : VALUE, defaultSort: 'war', defaultBasis: 'totals', qualifiedBy: null, gate: { col: 'poss', min: IMPACT_QUALIFIED_POSS } };
    if (board === 'poe') return { cols: POE, defaultSort: 'poe_per_100', defaultBasis: 'totals', qualifiedBy: null, gate: { col: 'attempts', min: POE_QUALIFIED_FGA } };
    if (bpmOnly && pro) return { cols: IMPACT_BPM, defaultSort: 'bpm', defaultBasis: 'per100', qualifiedBy: 'bpm_rank' };
    if (impact === 'current' && impactViewsFor(league, true).includes('current')) return { cols: IMPACT_CURRENT, defaultSort: 'current', defaultBasis: 'per100', qualifiedBy: null };
    // every impact measure is already per 100 possessions and WAR a season total: one basis. The pros' qualifiers are the
    // players player_impact ranks on the headline column; college's ncaa_rapm has no ranks, so its board keeps its own gate
    return { cols: pro ? IMPACT_PRO : IMPACT_COLLEGE, defaultSort: 'rapm', defaultBasis: 'per100', qualifiedBy: pro ? 'rapm_rank' : null };
}

/** A producer column on this basis, or null for an unavailable basis or a display-only scale. */
export function srcFor(col: Col, basis: Basis): string | null {
    return typeof col.src === 'string' ? col.src : col.src[basis] ?? null;
}
export function labelFor(col: Col, basis: Basis): string {
    return typeof col.label === 'string' ? col.label : col.label[basis] ?? Object.values(col.label)[0]!;
}

/**
 * The bases a board ships: its default, plus every basis some count column has a producer column for, in BASES order.
 * Given the season's rows, a basis is offered only when one of its columns has a value: a season the producer has not
 * backfilled (per game and per 75 landed in 2026) hides the basis instead of showing a board of dashes.
 */
export function offeredBases(spec: BoardSpec, rows?: readonly Record<string, unknown>[]): Basis[] {
    return BASES.filter((b) => b === spec.defaultBasis || spec.cols.some((c) => {
        const s = typeof c.src === 'string' ? null : c.src[b];
        return s != null && (rows == null || rows.some((r) => numberOrNull(r[s]) != null));
    }));
}
/** Percentiles are offered when some column of the board carries a producer `_pct` (the caller checks the rows). */
export function hasPercentiles(rows: readonly Record<string, unknown>[], spec: BoardSpec, basis: Basis): boolean {
    return spec.cols.some((c) => {
        const s = srcFor(c, basis);
        return s != null && rows.some((r) => numberOrNull(r[`${s}_pct`]) != null);
    });
}

/** One cell as shown: the producer's value, rank and percentile, all of the ONE column the basis resolved to. */
export interface Cell { src: string | null; value: number | null; rank: number | null; pct: number | null }
export function cellOf(row: Record<string, unknown>, col: Col, basis: Basis): Cell {
    const src = srcFor(col, basis);
    if (col.poeScale) {
        const stats = poeStats({ attempts: numberOrNull(row.attempts), poe: numberOrNull(row.poe), poe_se: numberOrNull(row.poe_se) });
        return { src, value: stats[col.poeScale], rank: null, pct: null };
    }
    if (src == null) return { src, value: null, rank: null, pct: null };
    return { src, value: numberOrNull(row[src]), rank: numberOrNull(row[`${src}_rank`]), pct: numberOrNull(row[`${src}_pct`]) };
}

/** The number a cell prints: the value, or in the Percentiles view the same column's percentile. */
export function shown(row: Record<string, unknown>, col: Col, basis: Basis, view: View): number | null {
    const c = cellOf(row, col, basis);
    return view === 'percentiles' ? c.pct : c.value;
}

/**
 * The rows by the shown number of the sort column: best first (a percentile, or a value whose higher is better, falls;
 * a lower-is-better value rises), nulls last, then the producer's row order. No rank is computed: this only orders.
 */
export function sortRows<T extends Record<string, unknown>>(rows: readonly T[], col: Col, basis: Basis, view: View): T[] {
    const asc = view === 'values' && col.lowerBetter === true;
    return rows
        .map((r, i) => ({ r, i, v: shown(r, col, basis, view) }))
        .sort((a, b) => (a.v == null ? (b.v == null ? a.i - b.i : 1) : b.v == null ? -1 : (asc ? a.v - b.v : b.v - a.v) || a.i - b.i))
        .map((x) => x.r);
}

/** The board a bare URL shows: impact, except college without Plus once 'gop-plus' launched (its impact board is RAPM alone, a Plus page). */
export const defaultBoard = (league: BasketballLeague, bpmOnly: boolean): Board => (bpmOnly && (league === 'mbb' || league === 'wbb') ? 'teams' : 'impact');

/** The controls a request asked for, resolved against what the board ships. `notes` says what was asked for and not shown. */
export interface Controls {
    board: Board;
    group: TeamGroup;
    unit: UnitSize;
    /** the Impact board's column set ('measures' outside the NBA) */
    impact: ImpactView;
    basis: Basis;
    view: View;
    qualified: boolean;
    sort: string;
    /** the bases the basis select offers (offeredBases over the season's rows) */
    bases: Basis[];
    /** a requested basis that is not shown: one the board or this season has no column for, or 'unknown' (not a basis at all) */
    basisFallback: Basis | 'unknown' | null;
    /** the Percentiles view was asked for on a board with none */
    viewFallback: boolean;
}

const pick = <T extends string | number>(list: readonly T[], v: string | null, dflt: T): T => list.find((x) => String(x) === v) ?? dflt;

/** The board and team group a URL opens on: an unknown one, or one this viewer has no page for, is the league's first. */
export function boardAsked(sp: URLSearchParams, league: BasketballLeague, war: boolean, bpmOnly: boolean): { board: Board; group: TeamGroup } {
    const first = defaultBoard(league, bpmOnly);
    return { board: pick(boardsFor(war).filter((b) => b !== 'impact' || first === 'impact'), sp.get('board'), first), group: pick(TEAM_GROUPS, sp.get('group'), 'ratings') };
}

/**
 * The URL's controls: every one whitelisted. An unknown basis is never passed on: it resolves to the board's default and
 * `basisFallback` names what was asked (a typo or a basis this board has no columns for), so nothing falls through silently.
 * `pctAvailable` is hasPercentiles over the board's rows; without it the view is Values and `viewFallback` says so.
 * `rows` (the season's, once read) narrows the bases to those with values; without it every basis the board ships is offered.
 * `bpmOnly` (a viewer without Plus once 'gop-plus' launched): the pros' impact board is BPM alone, in its one view, and
 * college, whose impact board is RAPM alone, starts on the teams board (defaultBoard). `fours`: the season has four-man units (hasFours).
 */
export function parseControls(sp: URLSearchParams, league: BasketballLeague, pctAvailable: (spec: BoardSpec, basis: Basis) => boolean, war = false, rows?: readonly Record<string, unknown>[], bpmOnly = false, wnbaCurrent = false, fours = false): Controls {
    const { board, group } = boardAsked(sp, league, war, bpmOnly);
    const unit = pick(unitSizes(fours), sp.get('unit'), 5);
    const impact = bpmOnly ? 'measures' : pick(impactViewsFor(league, wnbaCurrent), sp.get('impact'), 'measures');
    const spec = boardSpec(board, league, group, impact, bpmOnly);
    const asked = sp.get('basis');
    const bases = offeredBases(spec, rows);
    const basis = bases.find((b) => b === asked) ?? spec.defaultBasis;
    const basisFallback = asked == null || asked === basis ? null : (BASES as readonly string[]).includes(asked) ? (asked as Basis) : 'unknown';
    const wantPct = sp.get('view') === 'percentiles';
    const view: View = wantPct && pctAvailable(spec, basis) ? 'percentiles' : 'values';
    // Legacy POE/FGA links describe the same order as the per-100 column.
    const requested = sp.get('sort');
    const sortKey = board === 'poe' && requested === 'poe_per_shot' ? 'poe_per_100' : requested;
    const sort = spec.cols.find((c) => c.key === sortKey)?.key ?? spec.defaultSort;
    return { board, group, unit, impact, bases, basis, view, qualified: sp.get('qualified') !== 'all', sort, basisFallback, viewFallback: wantPct && view === 'values' };
}

/**
 * The impact boards' own gate, in offensive possessions: college (ncaa_rapm has no ranks), Season vs Current, the WAR board,
 * and a pro season whose rows carry no rank (rankedSpec). A quarter of a team's season possessions, roughly (NBA ~8,300,
 * WNBA ~3,500, college ~2,400).
 */
export const IMPACT_QUALIFIED_POSS: Record<BasketballLeague, number> = { nba: 2000, wnba: 800, mbb: 600, wbb: 600 };

/**
 * The impact board's spec for the rows read: a season with no producer rank at all (a pro season's first weeks, when nobody
 * has the possessions a rank needs) falls back to the board's own gate, as before the producer ranked players.
 */
export function rankedSpec(spec: BoardSpec, board: Board, rows: readonly Record<string, unknown>[]): BoardSpec {
    const by = spec.qualifiedBy;
    return board === 'impact' && by && !rows.some((r) => numberOrNull(r[by]) != null) ? { ...spec, qualifiedBy: null } : spec;
}

export function isQualified(row: Record<string, unknown>, spec: BoardSpec, league: BasketballLeague): boolean {
    if (spec.qualifiedBy) return numberOrNull(row[spec.qualifiedBy]) != null;
    if (spec.gate) return (numberOrNull(row[spec.gate.col]) ?? 0) >= spec.gate.min[league];
    return (numberOrNull(row.off_poss) ?? 0) >= IMPACT_QUALIFIED_POSS[league];
}

/** "KEYSHAWN.HALL" (ncaa_rapm's names) -> "Keyshawn Hall". ponytail: plain title case; "MCDONALD" reads "Mcdonald". */
export function ncaaName(raw: string): string {
    return raw.split(/[.\s]+/).filter(Boolean).map((w) => w.toLowerCase().replace(/(^|[-'])(\p{L})/gu, (_, p, c) => p + c.toUpperCase())).join(' ');
}
