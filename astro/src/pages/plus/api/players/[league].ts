import type { APIRoute } from 'astro';
import { readSavedStars, writeSavedStars } from '../../../../resources/plus';
import { isFeatureEnabled } from '../../../../utils/features';
import { plusOk, plusRefused, plusRequired, readPlusWrite } from '../../../../utils/plusApi';
import { isStarLeague, type StarLeague } from '../../../../utils/starredPlayers';

export const prerender = false;

// 'starred-players-sync' (ACC-2026-0509): a subscriber's starred players in one basketball league.
//   GET                             -> {ok, ids: [...], saved: whether a list was ever kept}
//   PUT application/json {ids: [...]} -> the stored list, which replaces the last one
// 404 for any other league, or while the league, the stars or the sync is off for the request.
const MAX_BODY = 4096;  // 200 ids of 12 digits, quoted, fit

function starLeague(league: string | undefined, locals: App.Locals): StarLeague | null {
    const on = isStarLeague(league) && [league, 'bball-starred-players', 'starred-players-sync'].every((f) => isFeatureEnabled(f, locals));
    return on ? league : null;
}

export const GET: APIRoute = async ({ params, locals }) => {
    if (!locals.plus) return plusRequired();
    const league = starLeague(params.league, locals);
    return league ? plusOk(await readSavedStars(locals.plus.email, league)) : plusRefused(404, 'not found');
};

export const PUT: APIRoute = async ({ params, request, locals }) => {
    if (!locals.plus) return plusRequired();
    const league = starLeague(params.league, locals);
    if (!league) return plusRefused(404, 'not found');
    const read = await readPlusWrite(request, MAX_BODY);
    if ('refused' in read) return read.refused;
    const ids = (read.body as { ids?: unknown } | null)?.ids;
    // a body without a list is a mistake, not a cleared list
    if (!Array.isArray(ids)) return plusRefused(400, 'send {ids: [...]}');
    try { return plusOk(await writeSavedStars(locals.plus.email, league, ids)); }
    catch (e) {
        // KV takes one write a second to a key: a burst of stars gets a retryable answer
        console.error(`plus players write: ${e}`);
        return plusRefused(503, 'try again');
    }
};
