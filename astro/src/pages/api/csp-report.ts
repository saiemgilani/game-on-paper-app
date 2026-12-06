import type { APIRoute } from 'astro';
import { readCapped } from '../../utils/feedback';

export const prerender = false;

// Browsers POST a violation of the Report-Only policy (utils/securityHeaders.ts, `report-uri`) here. One line per
// report goes to the Workers logs (observability is on in wrangler.jsonc), where the enforcing decision reads them.
// Nothing is stored, and the middleware writes no request_log row for it.
const MAX_BODY = 8 * 1024;
const FIELDS = ['effective-directive', 'violated-directive', 'blocked-uri', 'source-file', 'line-number', 'disposition'];

/** A URL without its query or fragment, which can carry a preview or sign-in token; a keyword (inline, eval) as is. */
function strip(v: unknown): string {
    const s = String(v);
    try { const u = new URL(s); return (u.origin + u.pathname).slice(0, 200); } catch { return s.slice(0, 200); }
}

export const POST: APIRoute = async ({ request }) => {
    const raw = request.body ? await readCapped(request.body, MAX_BODY).catch(() => new Uint8Array(0)) : new Uint8Array(0);
    if (raw === null) return new Response(null, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    try {
        const r = JSON.parse(new TextDecoder().decode(raw))?.['csp-report'] ?? {};
        const line: Record<string, unknown> = {};
        for (const f of FIELDS) if (r[f] !== undefined) line[f] = strip(r[f]);
        if (r['document-uri'] !== undefined) line.page = strip(r['document-uri']);
        console.warn(`csp-report ${JSON.stringify(line)}`);
    } catch { /* not a report: nothing to log */ }
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
};
