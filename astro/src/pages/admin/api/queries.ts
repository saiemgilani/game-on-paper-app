import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { ownerPostBody } from '../../../utils/adminAuth';
import { apiHeaders } from '../../../utils/telemetry';

export const prerender = false;

// The Queries tab's API (utils/adminQueriesTab.ts). The owner only. The queries are a fixed list of SQL files on the
// API host (python/sql/queries), run there through the read-only database role with a statement timeout and a row
// cap (python/gop_routes.py _query). All this route passes on is a name from that list: no SQL, and no parameters.
//   POST json {}      -> { ok: true, queries: [{ name, title }] }
//   POST json {name}  -> { ok: true, name, title, columns, rows, truncated } | { ok: false, error }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, locals }) => {
    const ask = await ownerPostBody(request, locals);
    if (ask instanceof Response) return ask;
    const name = ask.name;
    if (name !== undefined && (typeof name !== 'string' || !/^[a-z0-9_]{1,60}$/.test(name))) return json({ ok: false, error: 'unknown query' }, 400);
    try {
        const r = await fetch(`${getSecret('PYTHON_HTTP_URL') || 'http://python:5000'}/gop/admin/${name === undefined ? 'queries' : `query?name=${name}`}`, {
            headers: { 'X-GOP-Key': getSecret('GOP_INGEST_KEY') ?? '', ...apiHeaders(getSecret('GOP_ORIGIN_KEY')) },
            signal: AbortSignal.timeout(10_000),
        });
        // an API host from before this endpoint answers 404: the tab says it is not set up there yet
        if (!r.ok) return json({ ok: false, error: r.status === 404 ? 'Queries are not set up on the API host yet (it runs an older build).' : `The API host answered HTTP ${r.status}.` }, 502);
        const body = await r.json() as Record<string, unknown>;
        return json(name === undefined ? { ok: true, queries: Array.isArray(body.queries) ? body.queries : [] } : body);
    } catch {
        return json({ ok: false, error: 'The API host did not answer.' }, 502);
    }
};
