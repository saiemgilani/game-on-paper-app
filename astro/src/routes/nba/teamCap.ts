// /nba/team/<id>/cap ('nba-team-cap-sheet', ACC-0375). Middleware 404s it for anyone without the flag. Here: every
// render is no-store; a missing token, a failed read or an admin_only_fields name it cannot strip is a notice for an admin and the 404 for anyone else; a viewer
// without Plus (owner D5) gets the Plus card and none of the file; a Plus viewer gets the team's sheet with the file's
// admin_only_fields removed, which only an admin keeps.
import type { AstroGlobal } from 'astro';
import { getSecret } from 'astro:env/server';
import { readCapFile } from '../../resources/nbaCap';
import { teamById, type Team } from '../../nba/data/teams';
import { retrieveCapValue } from '../../resources/nbaCapValue';
import { hasPlusView, isFeatureEnabled } from '../../utils/features';
import { sheetFor, stripAdminOnly, unknownAdminFields, type CapFile, type CapSheet } from '../../utils/nbaCap';
import { capValue, capValueAllowed, type CapValue, type CapValueReads } from '../../utils/nbaCapValue';
import { uncacheable } from './cache';

export type NbaTeamCapPrep =
    | { notFound: true }
    | { team: Team; notice: string }
    | { team: Team; teaser: true; valueTeaser?: boolean }
    /** `value` ('nba-cap-value'): the column's numbers, null when they can't be had; absent with the flag off */
    | { team: Team; sheet: CapSheet; value?: CapValue | null };

export const CAP_UNCONFIGURED = 'Cap data is not configured: the NBA_CAP_DATA_TOKEN secret is not set on this deploy.';
export const CAP_UNAVAILABLE = 'Cap data is unavailable: the read of gop_team_cap.json from sportsdataverse/nba-cap-data failed. See the Worker log for the cause.';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const isLocal = (url: string | undefined): boolean => { try { return LOCAL_HOSTS.has(new URL(url ?? '').hostname); } catch { return false; } };

/**
 * PR evidence only: the pr-evidence workflow's local preview has no NBA_CAP_DATA_TOKEN, so with NBA_CAP_EVIDENCE_FIXTURE=1
 * (set only in that workflow, passed into the preview Worker by scripts/lighthouse-compare.mjs) the page renders the
 * synthetic test fixture as a Plus viewer would see it. Ignored unless the page is served from this machine AND the
 * backend is local too (production's PYTHON_HTTP_URL is api.gameonpaper.com) AND no token is set.
 */
export function evidenceFixtureOn(pageUrl: URL): boolean {
    return getSecret('NBA_CAP_EVIDENCE_FIXTURE') === '1' && !getSecret('NBA_CAP_DATA_TOKEN')
        && LOCAL_HOSTS.has(pageUrl.hostname) && isLocal(getSecret('PYTHON_HTTP_URL'));
}

export async function prepareNbaTeamCap(Astro: Pick<AstroGlobal, 'params' | 'locals' | 'response' | 'url'>): Promise<NbaTeamCapPrep> {
    uncacheable(Astro as AstroGlobal);
    // the header, footer and NBA styles read the league from here, as every basketball route sets it
    Astro.locals.league = 'nba';
    const team = /^\d+$/.test(Astro.params.id ?? '') ? teamById(Number(Astro.params.id)) : undefined;
    if (!team) return { notFound: true };
    const admin = Astro.locals.adminAuthed === true;
    const evidence = evidenceFixtureOn(Astro.url);
    const read = evidence
        ? { ok: true as const, file: (await import('../../../test/fixtures/nba-team-cap.json')).default as unknown as CapFile }
        : await readCapFile();
    if (!read.ok) return admin ? { team, notice: read.reason === 'unconfigured' ? CAP_UNCONFIGURED : CAP_UNAVAILABLE } : { notFound: true };
    const unknown = unknownAdminFields(read.file);
    if (unknown.length) return admin ? { team, notice: `gop_team_cap.json lists admin_only_fields this page cannot strip: ${unknown.join(', ')}. Add them to ADMIN_FIELD_PATHS (utils/nbaCap.ts).` } : { notFound: true };
    const sheet = sheetFor(read.file, team.espn_id, team.tricode);
    if (!sheet) return admin ? { team, notice: `gop_team_cap.json has no sheet for ${team.tricode} (ESPN id ${team.espn_id}).` } : { notFound: true };
    const withValue = isFeatureEnabled('nba-cap-value', Astro.locals);
    if (!evidence && !hasPlusView(Astro.locals)) return { team, teaser: true, ...(withValue && { valueTeaser: true }) };
    // an admin outside ?admin_view=live (middleware sets adminPlus): live renders what everyone else gets
    const shown = Astro.locals.adminPlus === true ? sheet : stripAdminOnly(sheet, read.file.admin_only_fields);
    // asked of the stripped sheet: a cap or salaries the reader may not see take the column with them, and its reads
    if (!withValue || !capValueAllowed(shown)) return { team, sheet: shown };
    return { team, sheet: shown, value: await readCapValue(shown, evidence) };
}

/** The column's numbers, or null: a failed read costs the column, never the sheet. */
async function readCapValue(sheet: CapSheet, evidence: boolean): Promise<CapValue | null> {
    try {
        return capValue(sheet, evidence
            ? (await import('../../../test/fixtures/nba-cap-value.json')).default as CapValueReads
            : await retrieveCapValue(sheet.season));
    } catch (err) {
        console.error('nba cap value: the read failed', err);
        return null;
    }
}
