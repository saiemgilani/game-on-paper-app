/**
 * Behind 'cfb-special-teams-phase': the college football team-season page's Special Teams table, from the producer's
 * `cfb_special_teams_phase` release (sdv-py `cfb_special_teams_phase`, served as `special_teams_phase`). One row per
 * team-season. Per phase the producer publishes `_n` (opportunities), `_epa_raw`, `_epa_shrunk` (EPA per opportunity
 * from the rated team's side, shrunk toward the phase's league mean: the display value), `_epa_per_game` (the shrunk
 * deviation per game) and `_rank` (on `_shrunk`, 1 = best); plus the special-teams total per game and FG makes over
 * expected per attempt.
 *
 * Every phase is a weak signal over one season. Kick returns are labelled noisier: on 2014-2023 they are the one phase
 * whose shrunk value is less reliable split-half than the raw value, so the table marks that row as noisier.
 */
import type { MetricFormat } from './misc';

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

export const NOISY_HOVER = 'Noisier: the one phase where shrinking toward the average did not make the value more consistent between the two halves of a season (checked on 2014-2023); read the rank loosely';

export const PER_PLAY_FORMAT: MetricFormat = 'num2';

/** One team-season row of `special_teams_phase`. */
export type SpecialTeamsRow = Record<string, unknown> & { season?: number; team_id: string | number };

/** The columns `retrieveTeamSpecialTeamsPhase` asks for: the ones the table reads. */
export const SPECIAL_TEAMS_COLUMNS: string[] = [
    'season', 'team_id',
    ...PHASES.flatMap((p) => ['n', 'epa_shrunk', 'epa_per_game', 'rank'].map((x) => `${p.key}_${x}`)),
    'st_epa_per_game', 'st_rank', 'fg_att', 'fg_moe_shrunk', 'fg_rank',
];

export interface PhaseCell {
    /** EPA per opportunity, shrunk */
    value: number;
    /** EPA per game above an average unit */
    perGame: number | null;
    rank: number | null;
    opportunities: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The displayed cell for one phase, or null when the team has no opportunity in it. The release ranks an unrated
 * team after every rated one, so the opportunity count, not the rank, decides.
 */
export function phaseCell(row: SpecialTeamsRow | null | undefined, key: Phase['key']): PhaseCell | null {
    if (!row) return null;
    const opportunities = num(row[`${key}_n`]);
    const value = num(row[`${key}_epa_shrunk`]);
    if (opportunities === null || opportunities <= 0 || value === null) return null;
    return { value, perGame: num(row[`${key}_epa_per_game`]), rank: num(row[`${key}_rank`]), opportunities };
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
