import type { APIRoute } from 'astro';
import { readCapped } from '../../utils/feedback';
import { CSP_POLICY, EMBED_CSP_POLICY } from '../../utils/securityHeaders';

export const prerender = false;

// Browsers POST a violation of the policy, enforced or Report-Only (utils/securityHeaders.ts, `report-uri`) here. At most one line per
// request goes to the Workers logs (observability is on in wrangler.jsonc), where the enforcing decision reads them.
// Nothing is stored, and the middleware writes no request_log row for it.
// The logs are UNTRUSTED: anyone can post a report naming any origin. The enforcing PR checks every origin a report
// names against the code before it allows it; a report alone is never a reason to allow a host.
const MAX_BODY = 8 * 1024;
const FIELDS = ['effective-directive', 'violated-directive', 'blocked-uri', 'source-file', 'line-number', 'column-number', 'status-code', 'disposition'];
// browser extensions inject their own scripts on any page: their reports say nothing about the site
// (some browsers name the scheme alone, others report an origin wrapped in blob: or filesystem: URLs)
const EXTENSION = /^(?:chrome|moz|safari|safari-web|ms-browser)-extension(:|$)/i;

// URL parsing removes surrounding C0 controls and spaces as well as
// embedded ASCII tabs and line breaks. Check the same scheme we would log.
function extensionURL(value: unknown): boolean {
    if (typeof value !== 'string') return false;
    const url = value.trim().replace(/[\t\r\n]/g, '');
    let start = 0, end = url.length;
    // Each wrapper introduces another URL with its own leading whitespace.
    const lower = url.toLowerCase();
    for (;;) {
        while (start < end && url.charCodeAt(start) <= 32) start++;
        if (lower.startsWith('blob:', start)) start += 'blob:'.length;
        else if (lower.startsWith('filesystem:', start)) start += 'filesystem:'.length;
        else break;
    }
    while (end > start && url.charCodeAt(end - 1) <= 32) end--;
    return EXTENSION.test(url.slice(start, end));
}

// Per-isolate bucket, as api/client-log.ts keeps: 30 reports a minute per IP. Imperfect on Workers (memory is
// per isolate), enough to keep one client from flooding the log.
const buckets = new Map<string, { n: number; t0: number }>();
function overBudget(ip: string, now = Date.now()): boolean {
    if (buckets.size > 10000) buckets.clear();
    const b = buckets.get(ip) ?? { n: 0, t0: now };
    if (now - b.t0 > 60_000) { b.n = 0; b.t0 = now; }
    b.n++;
    buckets.set(ip, b);
    return b.n > 30;
}

/** An http(s) URL without its query or fragment (either can carry a preview or sign-in token); any other URL by
 * its scheme only (blob:, data:); a keyword (inline, eval) as is. */
function strip(v: unknown): string {
    if (typeof v !== 'string') return '[invalid]';
    // Reject embedded controls before URL normalization can join separate
    // parts of a relative path into a misleading page or authority.
    if (/[\p{Cc}\p{Cf}]/u.test(v.split(/[?#]/, 1)[0])) return '[invalid]';
    const s = v.trim();
    try {
        const u = new URL(s);
        return (u.protocol === 'http:' || u.protocol === 'https:' ? u.origin + u.pathname : u.protocol).slice(0, 200);
    } catch {
        // Relative and malformed reports can contain the same private query
        // parameters as absolute URLs. Keep directive names, never raw input.
        // HTTP treats a backslash as a separator and strips embedded tabs
        // and newlines. A disguised network path can contain userinfo.
        const bare = s.split(/[?#]/, 1)[0];
        if (bare.startsWith('/') && !bare.startsWith('//') && !bare.includes('\\')) return bare.slice(0, 200);
        // Only documented browser labels are useful without a path.
        return ['inline', 'eval', 'wasm-eval', 'wasm-unsafe-eval', 'trusted-types-policy',
            'trusted-types-sink', 'data', 'blob', 'self'].includes(bare) ? bare : '[invalid]';
    }
}

const done = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// A policy as its directives in any order, each with its sources in any order: browsers may write the policy back their own way.
// report-uri is left out, since some give it as a full URL.
const canonical = (policy: string) => policy.split(';').map((d) => d.trim().toLowerCase().split(/\s+/))
    .filter(([name]) => name && name !== 'report-uri')
    .map(([name, ...sources]) => `${name} ${sources.sort().join(' ')}`).sort().join(';');
const SENT = new Set([CSP_POLICY, EMBED_CSP_POLICY].map(canonical));

/** Whether the policy a report names is one this deploy sends: 'other' is a page kept from before a policy change, a page
 * something rewrote, or a made-up report. Only this word is logged, never the policy: a browser without one says nothing. */
const policyLabel = (policy: unknown) => (typeof policy !== 'string' || !policy.trim() ? undefined : SENT.has(canonical(policy)) ? 'current' : 'other');

// Both browser formats use the same allowlist and redaction. Never include
// samples, policy strings, user agents or arbitrary fields from the envelope.
function logViolation(r: Record<string, unknown>) {
    if (['blocked-uri', 'source-file', 'document-uri'].some(f => extensionURL(r[f]))) return false;
    const line: Record<string, string> = {};
    for (const f of FIELDS) {
        const value = r[f];
        if (value === undefined) continue;
        // Only URI fields can contain paths. Never copy a URL supplied
        // as a directive, disposition or line number into the logs.
        if (f === 'disposition') {
            if (value === 'report' || value === 'enforce') line[f] = value;
        } else if (f === 'status-code') {
            if ((typeof value === 'string' || typeof value === 'number') && /^(0|[1-5][0-9]{2})$/.test(String(value))) line[f] = String(value);
        } else if (f === 'line-number' || f === 'column-number') {
            if ((typeof value === 'string' || typeof value === 'number') && /^[0-9]{1,10}$/.test(String(value))) line[f] = String(value);
        } else if (f.endsWith('-directive')) {
            const directive = typeof value === 'string' ? value.trim().split(/[?#\s]/, 1)[0] : '';
            if (/^[a-z][a-z0-9-]{0,63}$/i.test(directive)) line[f] = directive.toLowerCase();
        } else line[f] = strip(value);
    }
    // Lines, HTTP status and URI fields alone cannot identify a policy violation.
    if (!line['effective-directive'] && !line['violated-directive']) return false;
    if (r['document-uri'] !== undefined) line.page = strip(r['document-uri']);
    const label = policyLabel(r['original-policy']);
    if (label) line.policy = label;
    console.warn(`csp-report ${JSON.stringify(line)}`);
    return true;
}

export const POST: APIRoute = async ({ request }) => {
    if (overBudget(request.headers.get('cf-connecting-ip') ?? 'unknown')) return done();
    const raw = request.body ? await readCapped(request.body, MAX_BODY).catch(() => new Uint8Array(0)) : new Uint8Array(0);
    if (raw === null) return new Response(null, { status: 413, headers: { 'Cache-Control': 'no-store' } });
    try {
        const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
        if (record(payload) && record(payload['csp-report'])) logViolation(payload['csp-report']);
        if (Array.isArray(payload)) {
            // A Reporting API batch still gets at most one log line per request.
            for (const report of payload) {
                if (!record(report) || report.type !== 'csp-violation' || !record(report.body)) continue;
                // An extension can report a violation on an ordinary web document.
                if (extensionURL(report.url)) continue;
                const body = report.body;
                // Use the sanitized envelope when a malformed document value
                // would otherwise hide the affected page. Never revive extension reports.
                if (extensionURL(body.documentURL)) continue;
                const documentURL = strip(body.documentURL) === '[invalid]' ? report.url : body.documentURL;
                if (logViolation({
                    'effective-directive': body.effectiveDirective,
                    'blocked-uri': body.blockedURL,
                    'source-file': body.sourceFile,
                    'document-uri': documentURL,
                    'line-number': body.lineNumber,
                    'column-number': body.columnNumber,
                    'status-code': body.statusCode,
                    disposition: body.disposition,
                    'original-policy': body.originalPolicy,
                })) break;
            }
        }
    } catch { /* not a report: nothing to log */ }
    return done();
};
