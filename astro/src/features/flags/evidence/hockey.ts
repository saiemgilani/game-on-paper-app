import type { FlagName } from '../registry';
import { type FlagEvidence } from './shared';

export const hockey = {
    'nhl': {
        leagues: ['site'], routes: ['/nhl', '/nhl/skaters', '/nhl/teams', '/nhl/games'], reads: [],
        sources: ['sportsdataverse-data release files, one CSV per season (features/hockey/data.ts)'],
        releases: ['nhl_skater_war', 'nhl_skater_rapm', 'nhl_goalie_gsax', 'nhl_team_ratings', 'nhl_game_predictions', 'nhl_schedules', 'nhl_rosters'],
        selector: '[data-flag="nhl"]', gates: ['owner-decision'], prs: [1283],
        todo: 'The model files are rebuilt by hand, so in season the pages are as old as the last run: schedule it before opening them.',
    },
} satisfies Partial<Record<FlagName, FlagEvidence>>;
