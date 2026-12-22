// Shared by the Data API reader and the evidence manifest, without UI imports.
export interface Phase {
    /** the release's column prefix, `<key>_epa_shrunk` */
    key: 'punt' | 'kickoff' | 'punt_return' | 'kick_return';
    label: string;
    hover: string;
    /** marked noisier in the table (kick returns) */
    noisy?: boolean;
}

export const PHASES: Phase[] = [
    { key: 'punt', label: 'Punting', hover: 'EPA per punt for the punting team' },
    { key: 'kickoff', label: 'Kickoffs', hover: 'EPA per kickoff for the kicking team' },
    { key: 'punt_return', label: 'Punt Returns', hover: 'EPA per opponent punt for the receiving team' },
    { key: 'kick_return', label: 'Kick Returns', hover: 'EPA per opponent kickoff for the receiving team', noisy: true },
];

/** The columns `retrieveTeamSpecialTeamsPhase` asks for: the ones the table reads. */
export const SPECIAL_TEAMS_COLUMNS: string[] = [
    // games: turns the published per-game edge back into a per-kick edge (see phaseCell)
    'season', 'team_id', 'games',
    ...PHASES.flatMap((p) => ['n', 'epa_shrunk', 'epa_per_game', 'rank'].map((x) => `${p.key}_${x}`)),
    'st_epa_per_game', 'st_rank', 'fg_att', 'fg_moe_shrunk', 'fg_rank',
];
