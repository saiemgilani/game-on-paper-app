import type { APIRoute } from 'astro';
import { readCapped } from '../../utils/feedback';

export const prerender = false;

// Browsers POST a violation of the Report-Only policy (utils/securityHeaders.ts) here. One line per report goes to
// the Workers logs (observability is on in wrangler.jsonc), where the enforcing decision reads them. Nothing is stored.
const MAX_BODY = 8 * 1024;
// the fields worth reading; a report also carries the page's full URL, which can hold a magic-link token
const FIELDS = ['effective-directive', 'violated-directive', 'blocked-uri', 'source-file', 'line-number', 'disposition'];

export const POST: APIRoute = async ({ request }) => {
    const raw = request.body ? await readCapped(request.body, MAX_BODY).catch(() => null) : null;
    if (raw === null) return new Response(null, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    try {
        const body = JSON.parse(new TextDecoder().decode(raw));
        const r = body?.['csp-report'] ?? body?.[0]?.body ?? {};
        const line: Record<string, unknown> = {};
        for (const f of FIELDS) if (r[f] !== undefined) line[f] = String(r[f]).slice(0, 200);
        // a page path only: the query string can carry a preview or sign-in token
        const page = String(r['document-uri'] ?? r['documentURL'] ?? '');
        try { line.page = new URL(page).pathname.slice(0, 200); } catch { /* not a URL */ }
        console.warn(`csp-report ${JSON.stringify(line)}`);
    } catch { /* not JSON: nothing to log */ }
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
};
