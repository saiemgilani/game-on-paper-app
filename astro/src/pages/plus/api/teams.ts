import type { APIRoute } from 'astro';
import { readSavedState, writeSavedTeams } from '../../../resources/plus';

export const prerender = false;

// 'gop-plus': a subscriber's saved teams, the scoreboard's "My teams" list.
//   GET -> {ok, teams: {cfb: [...], nfl: [...]}, set: [leagues ever saved]}
//   PUT application/json {cfb?: [...], nfl?: [...]} -> the stored state; only the leagues sent are written
// The middleware answers 401 without an entitlement and keeps this no-store. A PUT must come from this
// site's own pages (Origin), as JSON, and small: the gop_pro cookie is SameSite=Lax, and this is the
// second lock.
const NO_STORE = { 'Cache-Control': 'no-store' };
const MAX_BODY = 4096;

export const GET: APIRoute = async ({ locals }) => {
    if (!locals.plus) return Response.json({ ok: false, error: 'plus required' }, { status: 401, headers: NO_STORE });
    const state = await readSavedState(locals.plus.email);
    return Response.json({ ok: true, teams: state.teams, set: state.set }, { headers: NO_STORE });
};

export const PUT: APIRoute = async ({ request, locals }) => {
    if (!locals.plus) return Response.json({ ok: false, error: 'plus required' }, { status: 401, headers: NO_STORE });
    if (request.headers.get('origin') !== new URL(request.url).origin) {
        return Response.json({ ok: false, error: 'cross-site request' }, { status: 403, headers: NO_STORE });
    }
    if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
        return Response.json({ ok: false, error: 'send JSON' }, { status: 415, headers: NO_STORE });
    }
    // refuse a declared-large body before reading it; a body without a content-length (chunked) is read whole and
    // then refused if it is too large, which the Worker's own request-size limit bounds
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY) {
        return Response.json({ ok: false, error: 'too large' }, { status: 413, headers: NO_STORE });
    }
    const text = await request.text();
    if (text.length > MAX_BODY) return Response.json({ ok: false, error: 'too large' }, { status: 413, headers: NO_STORE });
    let body: unknown;
    try { body = JSON.parse(text); } catch {
        return Response.json({ ok: false, error: 'not JSON' }, { status: 400, headers: NO_STORE });
    }
    try {
        const state = await writeSavedTeams(locals.plus.email, body);
        return Response.json({ ok: true, teams: state.teams, set: state.set }, { headers: NO_STORE });
    } catch (e) {
        // KV takes one write per key per second: a burst of saves gets a retryable answer, not a 500
        console.error(`plus teams write: ${e}`);
        return Response.json({ ok: false, error: 'try again' }, { status: 503, headers: NO_STORE });
    }
};
