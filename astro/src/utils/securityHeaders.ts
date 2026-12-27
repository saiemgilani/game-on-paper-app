// Security headers for every Worker response (ACC-2026-0183, lane G12). src/worker.ts's default entrypoint adds
// them after the Site entrypoint answers, so a Workers Caching HIT gets them too. public/_headers repeats them for
// the static files and prerendered pages, which Workers Static Assets serves without running the Worker
// (test/securityHeaders.test.ts keeps the two copies equal).
import { FLAGS, isFeatureEnabled } from './features';

/** The report endpoint for the policy, enforced or Report-Only (src/pages/api/csp-report.ts logs what it receives). */
const CSP_REPORT_PATH = '/api/csp-report';

/**
 * Sentry's browser ingest origin, once the Sentry lane (G-Sentry) ships a browser SDK: put the DSN's host here
 * (e.g. 'https://o123.ingest.us.sentry.io') and it joins connect-src. Empty = no Sentry origin allowed. public/_headers
 * holds a copy of the policy: paste the new one there too (test/securityHeaders.test.ts fails until you do).
 */
const SENTRY_INGEST_ORIGIN = '';

// What the pages load, checked against the code and a week of reports (2026-12-16 to 12-23, 234,724 of them):
// - scripts: our own (/assets, /_astro), inline scripts on every page (hence 'unsafe-inline'; a nonce or
//   hash list would be a later, stricter policy), Plausible, and Cloudflare's same-origin /cdn-cgi/ bot-detection script.
//   Cloudflare Web Analytics is switched on for the zone (automatic setup), so its edge adds a script from
//   static.cloudflareinsights.com to most pages: it is in no template here. It posts to our own /cdn-cgi/rum ('self').
// - images: ESPN's logo/headshot CDN (a.espncdn.com) and share art (s.espncdn.com), NFL player photos
//   (static.www.nfl.com, the URLs in the roster data; utils/league.ts playerPhotoSrc), data: SVGs, and the flag
//   evidence screenshots on raw.githubusercontent.com (/admin/flags/*, utils/flagVotes.ts EVIDENCE_BASE).
// - connect: same-origin /api/* and Plausible's event endpoint. The Python API (api.gameonpaper.com) is called
//   only by the Worker (PYTHON_HTTP_URL), never by a browser, so it is not listed. The live score's WebSocket is
//   ours too, but Safari before 15.4 doesn't count wss: as 'self'.
// - frames: the YouTube embed in /changelog/2026-08-12, and our own page samples in /admin/access ('self').
// - forms: ours all post here, but /billing/checkout answers with a redirect to Stripe Checkout, and Chrome holds a form's
//   redirects to form-action too.
// - Turnstile (utils/turnstile.ts, on /pro/login and the /pricing request form): its script and its iframe.
// Not on: Rocket Loader, Zaraz. Turning on anything Cloudflare adds to the HTML needs its origins here first.
const CSP_DIRECTIVES: Array<[string, string[]]> = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", "'unsafe-inline'", 'https://plausible.io', 'https://challenges.cloudflare.com', 'https://static.cloudflareinsights.com']],
    ['style-src', ["'self'", "'unsafe-inline'"]],
    ['img-src', ["'self'", 'data:', 'blob:', 'https://a.espncdn.com', 'https://s.espncdn.com', 'https://static.www.nfl.com', 'https://raw.githubusercontent.com']],
    ['font-src', ["'self'", 'data:']],
    ['connect-src', ["'self'", 'wss://gameonpaper.com', 'https://plausible.io', ...(SENTRY_INGEST_ORIGIN ? [SENTRY_INGEST_ORIGIN] : [])]],
    ['frame-src', ["'self'", 'https://www.youtube-nocookie.com', 'https://challenges.cloudflare.com']],
    ['worker-src', ["'self'", 'blob:']],
    ['object-src', ["'none'"]],
    ['base-uri', ["'self'"]],
    ['form-action', ["'self'", 'https://checkout.stripe.com']],
    ['frame-ancestors', ["'self'"]],
    ['report-uri', [CSP_REPORT_PATH]],
];

const policy = (directives: Array<[string, string[]]>) => directives.map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
export const CSP_POLICY = policy(CSP_DIRECTIVES);
/** The same policy for the pages made to be framed by other sites (utils/chartEmbed.ts): any page may frame them. */
export const EMBED_CSP_POLICY = policy(CSP_DIRECTIVES.map(([k, v]) => [k, k === 'frame-ancestors' ? ['*'] : v]));

const ENFORCE = 'Content-Security-Policy';
const REPORT_ONLY = 'Content-Security-Policy-Report-Only';
const isHtml = (res: Response) => (res.headers.get('content-type') ?? '').startsWith('text/html');

/** The header the public gets the policy in: enforced once 'csp-enforce' is 'on', Report-Only until then (and after a rollback). */
export const cspHeader = (state: string | undefined = FLAGS['csp-enforce']): string => (state === 'on' ? ENFORCE : REPORT_ONLY);

/**
 * The policy enforced on one page of a viewer the 'csp-enforce' preview is on for (middleware's finalizePage).
 * Only their renders, which are no-store: a header set here would otherwise be kept with the cached page, and turning
 * enforcement off would need a purge. The public's header is withSecurityHeaders', set after the cache.
 */
export function withPreviewCsp(locals: Parameters<typeof isFeatureEnabled>[1], res: Response): Response {
    if ((locals?.preview === true || locals?.adminAuthed === true) && isFeatureEnabled('csp-enforce', locals)
        && isHtml(res) && !res.headers.has(ENFORCE)) res.headers.set(ENFORCE, CSP_POLICY);
    return res;
}

/** Set on every Worker response. HSTS leaves subdomains out: not every *.gameonpaper.com host is known to be HTTPS-only. */
export const SECURITY_HEADERS: Record<string, string> = {
    'Strict-Transport-Security': 'max-age=31536000',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
};

/**
 * A copy of the response with the security headers added; a header the route already set (e.g. /pro/auth's
 * Referrer-Policy: no-referrer, or /admin/access's stricter policy for a page sample) is kept. The policy goes on HTML
 * only: it means nothing on other types.
 *
 * `framable` (a chart's own page, utils/chartEmbed.ts isChartEmbedPath): another site may show it in a frame, so
 * X-Frame-Options is left out and the policy says so. Decided here, by the URL and after the cache, so nothing framable is
 * kept with a page; the site's 404 at such a URL (the flag off, no such chart) stays as closed as any page.
 */
export function withSecurityHeaders(res: Response, framable = false): Response {
    if (res.status === 101) return res; // a WebSocket upgrade can't be copied (and is not a page)
    // a Response from another entrypoint (or a fetch) has immutable headers, so always copy
    const out = new Response(res.body, res);
    const open = framable && out.status !== 404;
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k) && !(open && k === 'X-Frame-Options')) out.headers.set(k, v);
    // the 'csp-enforce' preview put the site's own policy on the page (withPreviewCsp), which would close the frame again
    if (open && out.headers.get(ENFORCE) === CSP_POLICY) out.headers.set(ENFORCE, EMBED_CSP_POLICY);
    if (isHtml(out) && !out.headers.has(ENFORCE) && !out.headers.has(REPORT_ONLY)) out.headers.set(cspHeader(), open ? EMBED_CSP_POLICY : CSP_POLICY);
    return out;
}
