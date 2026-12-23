/**
 * The read step of 'pregame-talent' (S16): both teams' roster talent for the college pregame page. routes/game.ts starts
 * it before the page's cache policy is set, so a failed read holds the page 5 minutes instead of hiding the table for hours.
 */
import { retrieveTeamTalent, type SDVTeamTalent } from '../resources/sdv';
import { isFeatureEnabled } from '../utils/features';
import type { League } from '../utils/league';

/**
 * By team id; null when the read failed. Undefined, with no read: the flag is off, the NFL, or two teams not known yet (ESPN's stand-ins
 * have negative ids). Never rejects.
 */
export type PregameTalent = Record<string, SDVTeamTalent> | null;

export function readPregameTalent(league: League, locals: App.Locals, season: number, team_ids: (string | number)[]): Promise<PregameTalent> | undefined {
    const known = team_ids.some((id) => /^\d+$/.test(String(id)));
    return league === 'cfb' && known && isFeatureEnabled('pregame-talent', locals) ? retrieveTeamTalent({ season, team_ids }) : undefined;
}
