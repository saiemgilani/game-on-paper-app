import type { APIRoute } from 'astro';
import { readSavedState, writeSavedTeams } from '../../../resources/plus';
import { isFeatureEnabled } from '../../../utils/features';
import { BBALL_MY_TEAMS_FLAG, parseSavedTeams, plusPieceLive, SAVED_TEAM_LEAGUES } from '../../../utils/plus';
import { plusOk, plusRefused, plusRequired, readPlusWrite } from '../../../utils/plusApi';

export const prerender = false;

// 'gop-plus': a subscriber's saved teams, the scoreboard's "My teams" list.
//   GET -> {ok, teams: {cfb: [...], nfl: [...], nba?: [...], ...}, set: [leagues ever saved]}
//   PUT application/json {cfb?: [...], nfl?: [...], nba?: [...], ...} -> the stored state; only the leagues sent are written
// A basketball league (nba, wnba, mbb, wbb) is read, written and answered only while its league flag and
// 'bball-my-teams' are on for the request (ACC-2026-0360); sent while off, it is dropped and missing from `set`.
// The middleware answers 401 without an entitlement and keeps this no-store. A PUT must come from this
// site's own pages (Origin), as JSON, and small (utils/plusApi.ts).
const MAX_BODY = 4096;

/** ACC-2026-0360: a basketball league's list is read and written only while its league flag and 'bball-my-teams' are on. */
function liveLeagues(locals: App.Locals): Set<string> {
    return new Set(SAVED_TEAM_LEAGUES.filter((l) => plusPieceLive(l, BBALL_MY_TEAMS_FLAG, (f) => isFeatureEnabled(f, locals))));
}

/** The stored state, cut to the live leagues. */
function visible(state: { teams: Record<string, string[]>; set: string[] }, live: Set<string>) {
    return { teams: Object.fromEntries(Object.entries(state.teams).filter(([l]) => live.has(l))), set: state.set.filter((l) => live.has(l)) };
}

export const GET: APIRoute = async ({ locals }) => {
    if (!locals.plus) return plusRequired();
    const live = liveLeagues(locals);
    try { return plusOk(visible(await readSavedState(locals.plus.email, live), live)); }
    catch { return plusRefused(503, 'try again'); }
};

export const PUT: APIRoute = async ({ request, locals }) => {
    if (!locals.plus) return plusRequired();
    const read = await readPlusWrite(request, MAX_BODY);
    if ('refused' in read) return read.refused;
    let { body } = read;
    const live = liveLeagues(locals);
    // a league that is not live is dropped from the write, as an unknown key is
    if (!body || typeof body !== 'object' || Array.isArray(body)) return plusRefused(400, 'send team lists');
    const entries = Object.entries(body).filter(([l]) => live.has(l));
    body = Object.fromEntries(entries);
    // Only an explicit empty array clears a saved league. Validate the entire patch before writing any key.
    if (entries.some(([, ids]) => !Array.isArray(ids) || ids.some(id => typeof id !== 'string' && typeof id !== 'number'))) {
        return plusRefused(400, 'invalid team list');
    }
    const clean = parseSavedTeams(body);
    for (const [league, ids] of entries) {
        if (ids.length && !clean[league as keyof typeof clean].length) return plusRefused(400, 'invalid team list');
    }
    try {
        return plusOk(visible(await writeSavedTeams(locals.plus.email, body, live), live));
    } catch {
        // KV takes one write per key per second: a burst of saves gets a retryable answer, not a 500
        console.error('plus teams write failed');
        return plusRefused(503, 'try again');
    }
};
