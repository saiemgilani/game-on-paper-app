// Security headers for every Worker response (ACC-2026-0183, lane G12). src/worker.ts's default entrypoint adds
// them after the Site entrypoint answers, so a Workers Caching HIT gets them too. public/_headers repeats them for
// the static files and prerendered pages, which Workers Static Assets serves without running the Worker
// (test/securityHeaders.test.ts keeps the two copies equal).

/** The report endpoint for the Report-Only policy (src/pages/api/csp-report.ts logs what it receives). */
export const CSP_REPORT_PATH = '/api/csp-report';

/**
 * Sentry's browser ingest origin, once the Sentry lane (G-Sentry) ships a browser SDK: put the DSN's host here
 * (e.g. 'https://o123.ingest.us.sentry.io') and it joins connect-src. Empty = no Sentry origin allowed. public/_headers
 * holds a copy of the policy: paste the new one there too (test/securityHeaders.test.ts fails until you do).
 */
export const SENTRY_INGEST_ORIGIN = '';

// What the pages load on 2026-12-05 (origin/main 9c9d21fb5):
// - scripts: our own (/assets, /_astro), inline scripts on every page (hence 'unsafe-inline'; a nonce or
//   hash list is the step before enforcing), Plausible, and Cloudflare's same-origin /cdn-cgi/ bot-detection script.
// - images: ESPN's logo/headshot CDN (a.espncdn.com) and share art (s.espncdn.com), data: SVGs, and the flag
//   evidence screenshots on raw.githubusercontent.com (/admin/flags/*, utils/flagVotes.ts EVIDENCE_BASE).
// - connect: same-origin /api/* and Plausible's event endpoint. The Python API (api.gameonpaper.com) is called
//   only by the Worker (PYTHON_HTTP_URL), never by a browser, so it is not listed.
// - frames: the YouTube embed in /changelog/2026-08-12.
// - Turnstile (utils/turnstile.ts, on /pro/login and the /pricing request form): its script and its iframe.
// Not on: Cloudflare Web Analytics, Rocket Loader, Zaraz (none in the HTML on 2026-12-05); turning one on
// needs its origins here first.
const CSP_DIRECTIVES: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", "'unsafe-inline'", 'https://plausible.io', 'https://challenges.cloudflare.com']],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:', 'https://a.espncdn.com', 'https://s.espncdn.com', 'https://raw.githubusercontent.com']],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', ["'self'", 'https://plausible.io', ...(SENTRY_INGEST_ORIGIN ? [SENTRY_INGEST_ORIGIN] : [])]],
    ['frame-src', ['https://www.youtube-nocookie.com', 'https://challenges.cloudflare.com']],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'"]],
    ['frame-ancestors', ["'self'"]],
    ['report-uri', [CSP_REPORT_PATH]],
];

// ponytail: Report-Only until a week of /api/csp-report logs is clean; enforcing is its own PR (lane G12).
export const CSP_REPORT_ONLY = CSP_DIRECTIVES.map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');

/** Set on every Worker response. HSTS leaves subdomains out: not every *.gameonpaper.com host is known to be HTTPS-only. */
export const SECURITY_HEADERS: Record<string, string> = {
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
};

/**
 * A copy of the response with the security headers added; a header the route already set (e.g. /pro/auth's
 * Referrer-Policy: no-referrer) is kept. The policy goes on HTML only: it means nothing on other types.
 */
export function withSecurityHeaders(res: Response): Response {
    if (res.status === 101) return res; // a WebSocket upgrade can't be copied (and is not a page)
    // a Response from another entrypoint (or a fetch) has immutable headers, so always copy
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
    if ((out.headers.get('content-type') ?? '').startsWith('text/html') && !out.headers.has('Content-Security-Policy-Report-Only'))
        out.headers.set('Content-Security-Policy-Report-Only', CSP_REPORT_ONLY);
    return out;
}
