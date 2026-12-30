import type { APIRoute } from 'astro';
import { changeSavedStars, readSavedStars } from '../../../../resources/plus';
import { isFeatureEnabled } from '../../../../utils/features';
import { plusOk, plusRefused, plusRequired, readPlusWrite } from '../../../../utils/plusApi';
import { cleanStars, isStarLeague, type StarLeague } from '../../../../utils/starredPlayers';

export const prerender = false;

// 'starred-players-sync' (ACC-2026-0509): a subscriber's starred players in one basketball league.
//   GET                             -> {ok, ids: [...], saved: whether a list was ever kept}
//   PUT application/json {add: [...], drop: [...]} -> the stored list, with those players added and taken off
// 404 for any other league, or while the league, the stars or the sync is off for the request.
const MAX_BODY = 8192;  // 200 ids of 12 digits, quoted, fit in each list

function starLeague(league: string | undefined, locals: App.Locals): StarLeague | null {
    const on = isStarLeague(league) && [league, 'bball-starred-players', 'starred-players-sync'].every((f) => isFeatureEnabled(f, locals));
    return on ? league : null;
}

export const GET: APIRoute = async ({ params, locals }) => {
    if (!locals.plus) return plusRequired();
    const league = starLeague(params.league, locals);
    if (!league) return plusRefused(404, 'not found');
    try { return plusOk(await readSavedStars(locals.plus.email, league)); }
    catch { return plusRefused(503, 'try again'); }
};

export const PUT: APIRoute = async ({ params, request, locals }) => {
    if (!locals.plus) return plusRequired();
    const league = starLeague(params.league, locals);
    if (!league) return plusRefused(404, 'not found');
    const read = await readPlusWrite(request, MAX_BODY);
    if ('refused' in read) return read.refused;
    const { add, drop } = (read.body ?? {}) as { add?: unknown; drop?: unknown };
    if (!Array.isArray(add) || !Array.isArray(drop)) return plusRefused(400, 'send {add: [...], drop: [...]}');
    if ([...add, ...drop].some(id => typeof id !== 'string' && typeof id !== 'number')) return plusRefused(400, 'invalid player list');
    const change = { add: cleanStars(add), drop: cleanStars(drop) };
    if ((add.length && !change.add.length) || (drop.length && !change.drop.length)) return plusRefused(400, 'invalid player list');
    try { return plusOk(await changeSavedStars(locals.plus.email, league, change, request.signal)); }
    catch {
        if (request.signal.aborted) return plusRefused(400, 'incomplete request');
        // KV takes one write a second to a key: a burst of stars gets a retryable answer
        console.error('plus players write failed');
        return plusRefused(503, 'try again');
    }
};
