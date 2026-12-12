import type { APIRoute } from 'astro';
import { readSavedState, writeSavedTeams } from '../../../resources/plus';
import { isFeatureEnabled } from '../../../utils/features';
import { BBALL_MY_TEAMS_FLAG, plusPieceLive, SAVED_TEAM_LEAGUES } from '../../../utils/plus';

export const prerender = false;

// 'gop-plus': a subscriber's saved teams, the scoreboard's "My teams" list.
//   GET -> {ok, teams: {cfb: [...], nfl: [...], nba?: [...], ...}, set: [leagues ever saved]}
//   PUT application/json {cfb?: [...], nfl?: [...], nba?: [...], ...} -> the stored state; only the leagues sent are written
// A basketball league (nba, wnba, mbb, wbb) is read, written and answered only while its league flag and
// 'bball-my-teams' are on for the request (ACC-2026-0360); sent while off, it is dropped and missing from `set`.
// The middleware answers 401 without an entitlement and keeps this no-store. A PUT must come from this
// site's own pages (Origin), as JSON, and small: the gop_pro cookie is SameSite=Lax, and this is the
// second lock.
const NO_STORE = { 'Cache-Control': 'no-store' };

/** ACC-2026-0360: a basketball league's list is read and written only while its league flag and 'bball-my-teams' are on. */
function liveLeagues(locals: App.Locals): Set<string> {
    return new Set(SAVED_TEAM_LEAGUES.filter((l) => plusPieceLive(l, BBALL_MY_TEAMS_FLAG, (f) => isFeatureEnabled(f, locals))));
}

/** The stored state, cut to the live leagues. */
function visible(state: { teams: Record<string, string[]>; set: string[] }, live: Set<string>) {
    return { teams: Object.fromEntries(Object.entries(state.teams).filter(([l]) => live.has(l))), set: state.set.filter((l) => live.has(l)) };
}
const MAX_BODY = 4096;

/** The body as text, or null once it passes `max` bytes (the read stops there). */
async function readCapped(request: Request, max: number): Promise<string | null> {
    const reader = request.body?.getReader();
    if (!reader) return '';
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) { await reader.cancel().catch(() => {}); return null; }
        chunks.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.byteLength; }
    return new TextDecoder().decode(all);
}

export const GET: APIRoute = async ({ locals }) => {
    if (!locals.plus) return Response.json({ ok: false, error: 'plus required' }, { status: 401, headers: NO_STORE });
    const live = liveLeagues(locals);
    const state = visible(await readSavedState(locals.plus.email, live), live);
    return Response.json({ ok: true, ...state }, { headers: NO_STORE });
};

export const PUT: APIRoute = async ({ request, locals }) => {
    if (!locals.plus) return Response.json({ ok: false, error: 'plus required' }, { status: 401, headers: NO_STORE });
    if (request.headers.get('origin') !== new URL(request.url).origin) {
        return Response.json({ ok: false, error: 'cross-site request' }, { status: 403, headers: NO_STORE });
    }
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
        return Response.json({ ok: false, error: 'send JSON' }, { status: 415, headers: NO_STORE });
    }
    // refuse a declared-large body before reading it, and stop reading any body at MAX_BODY bytes (a chunked one
    // declares no length)
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) {
        return Response.json({ ok: false, error: 'too large' }, { status: 413, headers: NO_STORE });
    }
    const text = await readCapped(request, MAX_BODY);
    if (text === null) return Response.json({ ok: false, error: 'too large' }, { status: 413, headers: NO_STORE });
    let body: unknown;
    try { body = JSON.parse(text); } catch {
        return Response.json({ ok: false, error: 'not JSON' }, { status: 400, headers: NO_STORE });
    }
    const live = liveLeagues(locals);
    // a league that is not live is dropped from the write, as an unknown key is
    if (body && typeof body === 'object' && !Array.isArray(body)) body = Object.fromEntries(Object.entries(body).filter(([l]) => live.has(l)));
    try {
        const state = visible(await writeSavedTeams(locals.plus.email, body), live);
        return Response.json({ ok: true, ...state }, { headers: NO_STORE });
    } catch (e) {
        // KV takes one write per key per second: a burst of saves gets a retryable answer, not a 500
        console.error(`plus teams write: ${e}`);
        return Response.json({ ok: false, error: 'try again' }, { status: 503, headers: NO_STORE });
    }
};
