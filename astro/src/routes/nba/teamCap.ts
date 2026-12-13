// /nba/team/<id>/cap ('nba-team-cap-sheet', ACC-0375). Middleware 404s it for anyone without the flag. Here: every
// render is no-store; a missing token, a failed read or an admin_only_fields name it cannot strip is a notice for an admin and the 404 for anyone else; a viewer
// without Plus (owner D5) gets the Plus card and none of the file; a Plus viewer gets the team's sheet with the file's
// admin_only_fields removed, which only an admin keeps.
import type { AstroGlobal } from 'astro';
import { readCapFile } from '../../resources/nbaCap';
import { teamById, type Team } from '../../nba/data/teams';
import { hasPlusView } from '../../utils/features';
import { sheetFor, stripAdminOnly, unknownAdminFields, type CapSheet } from '../../utils/nbaCap';
import { uncacheable } from './cache';

export type NbaTeamCapPrep =
    | { notFound: true }
    | { team: Team; notice: string }
    | { team: Team; teaser: true }
    | { team: Team; sheet: CapSheet };

export const CAP_UNCONFIGURED = 'Cap data is not configured: the NBA_CAP_DATA_TOKEN secret is not set on this deploy.';
export const CAP_UNAVAILABLE = 'Cap data is unavailable: the read of gop_team_cap.json from sportsdataverse/nba-cap-data failed. See the Worker log for the cause.';

export async function prepareNbaTeamCap(Astro: Pick<AstroGlobal, 'params' | 'locals' | 'response'>): Promise<NbaTeamCapPrep> {
    uncacheable(Astro as AstroGlobal);
    const team = /^\d+$/.test(Astro.params.id ?? '') ? teamById(Number(Astro.params.id)) : undefined;
    if (!team) return { notFound: true };
    const admin = Astro.locals.adminAuthed === true;
    const read = await readCapFile();
    if (!read.ok) return admin ? { team, notice: read.reason === 'unconfigured' ? CAP_UNCONFIGURED : CAP_UNAVAILABLE } : { notFound: true };
    const unknown = unknownAdminFields(read.file);
    if (unknown.length) return admin ? { team, notice: `gop_team_cap.json lists admin_only_fields this page cannot strip: ${unknown.join(', ')}. Add them to ADMIN_FIELD_PATHS (utils/nbaCap.ts).` } : { notFound: true };
    const sheet = sheetFor(read.file, team.espn_id, team.tricode);
    if (!sheet) return admin ? { team, notice: `gop_team_cap.json has no sheet for ${team.tricode} (ESPN id ${team.espn_id}).` } : { notFound: true };
    if (!hasPlusView(Astro.locals)) return { team, teaser: true };
    // an admin outside ?admin_view=live (middleware sets adminPlus): live renders what everyone else gets
    return { team, sheet: Astro.locals.adminPlus === true ? sheet : stripAdminOnly(sheet, read.file.admin_only_fields) };
}
