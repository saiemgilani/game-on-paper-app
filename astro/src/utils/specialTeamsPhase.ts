/**
 * Behind 'cfb-special-teams-phase': the college football team-season page's Special Teams table, from the producer's
 * `cfb_special_teams_phase` release (sdv-py `cfb_special_teams_phase`, served as `special_teams_phase`). One row per
 * team-season. Per phase the producer publishes `_n` (opportunities), `_epa_raw`, `_epa_shrunk` (EPA per opportunity
 * from the rated team's side, shrunk toward the phase's league mean: a level, not an edge), `_epa_per_game` (the
 * shrunk deviation per game) and `_rank` (on `_shrunk`, 1 = best); the table shows the deviation per kick and per game; plus the special-teams total per game and FG makes over
 * expected per attempt.
 *
 * Every phase is a weak signal over one season. Kick returns are labelled noisier: on 2014-2023 they are the one phase
 * whose shrunk value is less reliable split-half than the raw value, so the table marks that row as noisier.
 *
 * Behind 'nfl-special-teams-phase': the NFL team-season page's Special Teams table, the same columns and arithmetic from
 * the NFL producer's `nfl_special_teams_phase` (sdv-py `nfl_special_teams_phase`, served as nfl/special_teams_phase;
 * regular season, 1999 on). In the NFL, kickoffs fail that check as kick returns do, so both rows are marked.
 */
import type { League } from './league';
import { generateColorRampValue, type MetricFormat } from './misc';

export interface Phase {
    /** the release's column prefix, `<key>_epa_shrunk` */
    key: 'punt' | 'kickoff' | 'punt_return' | 'kick_return';
    label: string;
    hover: string;
    /** marked noisier in the table (kick returns) */
    noisy?: boolean;
}

/** The release's first season: the shrinkage constants were fitted on 2014-2023, and nothing earlier is published. */
export const SPECIAL_TEAMS_FIRST_SEASON = 2014;

export const PHASES: Phase[] = [
    { key: 'punt', label: 'Punting', hover: 'EPA per punt for the punting team' },
    { key: 'kickoff', label: 'Kickoffs', hover: 'EPA per kickoff for the kicking team' },
    { key: 'punt_return', label: 'Punt Returns', hover: 'EPA per opponent punt for the receiving team' },
    { key: 'kick_return', label: 'Kick Returns', hover: 'EPA per opponent kickoff for the receiving team', noisy: true },
];

/** The NFL's phases: the same four, with kickoffs marked noisier too (split-half .239 raw, .232 shrunk on 2014-2023). */
export const NFL_PHASES: Phase[] = PHASES.map((p) => (p.key === 'kickoff' ? { ...p, noisy: true } : p));

/** The NFL release's first season (nflverse play-by-play starts there). */
export const NFL_SPECIAL_TEAMS_FIRST_SEASON = 1999;

/** The phases a league's table draws; the keys, and so the columns read, are the same in both leagues. */
export const phasesOf = (league: League): Phase[] => (league === 'nfl' ? NFL_PHASES : PHASES);
/** The first season a league's release covers: no read before it. */
export const specialTeamsFirstSeason = (league: League): number => (league === 'nfl' ? NFL_SPECIAL_TEAMS_FIRST_SEASON : SPECIAL_TEAMS_FIRST_SEASON);

export const NFL_NOISY_HOVER = 'Noisier: shrinking toward the average did not make the value more consistent between the two halves of a season (checked on 2014-2023); read the rank loosely';

export const NOISY_HOVER = 'Noisier: the one phase where shrinking toward the average did not make the value more consistent between the two halves of a season (checked on 2014-2023); read the rank loosely';

export const PER_PLAY_FORMAT: MetricFormat = 'num2';

/** One team-season row of `special_teams_phase`. */
export type SpecialTeamsRow = Record<string, unknown> & { season?: number; team_id: string | number };

/** The columns `retrieveTeamSpecialTeamsPhase` asks for: the ones the table reads. */
export const SPECIAL_TEAMS_COLUMNS: string[] = [
    // games: turns the published per-game edge back into a per-kick edge (see phaseCell)
    'season', 'team_id', 'games',
    ...PHASES.flatMap((p) => ['n', 'epa_shrunk', 'epa_per_game', 'rank'].map((x) => `${p.key}_${x}`)),
    'st_epa_per_game', 'st_rank', 'fg_att', 'fg_moe_shrunk', 'fg_rank',
];

export interface PhaseCell {
    /** EPA per opportunity, shrunk: the unit's level, not its edge (an average kickoff unit sits near -0.09) */
    value: number;
    /** EPA per opportunity above an average unit (the shrunk deviation): the Per Kick column */
    perKick: number | null;
    /** EPA per game above an average unit: the Per Game column, perKick times opportunities per game */
    perGame: number | null;
    rank: number | null;
    opportunities: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The displayed cell for one phase, or null when the team has no opportunity in it. The release ranks an unrated
 * team after every rated one, so the opportunity count, not the rank, decides.
 *
 * `_epa_shrunk` is a level (league mean plus the shrunk deviation) while `_epa_per_game` is the deviation times
 * opportunities per game, so showing the two side by side put a level beside an edge: a kickoff unit at -0.06 per kick
 * is better than the -0.09 average and reads +0.17 a game. The release does not publish the mean, but it does publish
 * `games`, so the per-kick edge is per-game x games / opportunities, and both columns read "vs. average, higher is
 * better" with one sign.
 */
export function phaseCell(row: SpecialTeamsRow | null | undefined, key: Phase['key']): PhaseCell | null {
    if (!row) return null;
    const opportunities = num(row[`${key}_n`]);
    const value = num(row[`${key}_epa_shrunk`]);
    if (opportunities === null || opportunities <= 0 || value === null) return null;
    const perGame = num(row[`${key}_epa_per_game`]);
    const games = num(row.games);
    const perKick = perGame !== null && games !== null && games > 0 ? (perGame * games) / opportunities : null;
    return { value, perKick, perGame, rank: num(row[`${key}_rank`]), opportunities };
}

/**
 * The rank ramp's class, kept only when its side agrees with the value's sign: the ramp is by rank (median-centred)
 * and the value by the league mean, so a unit just above the median can be just below average. Green on a minus
 * sign (or red on a plus) read as a contradiction, so those cells are left unshaded.
 */
export function signedRampClass(rank: number | null, teamCount: number, signed: number | null): string | null {
    const cls = generateColorRampValue(rank, teamCount, true);
    if (cls === null || signed === null) return null;
    const level = Number(cls.replace('hulk-bg-level-', ''));
    if ((level >= 6 && signed < 0) || (level <= 3 && signed > 0)) return null;
    return cls;
}

export interface FieldGoalCell {
    /** makes over expected per attempt, shrunk */
    value: number;
    rank: number | null;
    attempts: number;
}

/** Field goals, or null when the team has no rated attempt (its trailing rank carries no meaning). */
export function fieldGoalCell(row: SpecialTeamsRow | null | undefined): FieldGoalCell | null {
    if (!row) return null;
    const attempts = num(row.fg_att);
    const value = num(row.fg_moe_shrunk);
    if (attempts === null || attempts <= 0 || value === null) return null;
    return { value, rank: num(row.fg_rank), attempts };
}

/** Whether the row rates the team in any phase or in field goals (nothing rated: no table). */
export function hasSpecialTeams(row: SpecialTeamsRow | null | undefined): boolean {
    return PHASES.some((p) => phaseCell(row, p.key) !== null) || fieldGoalCell(row) !== null;
}
