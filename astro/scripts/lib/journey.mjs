// Signing in as the test customer from a job, over plain fetch: the nightly signed-in journey
// (scripts/journey-check.mjs) and the flag-evidence job (scripts/flag-evidence.mjs) share it. The way in is
// POST /api/journey-token (src/pages/api/journey-token.ts), then the magic link's own two steps on /pro/auth, so a
// run exercises the sign-in a reader uses. Pure apart from the fetch it is handed (test/journey.test.ts).
import { createHmac } from 'node:crypto';

/** src/utils/preview.ts mintPreviewCookie, in node: `v1.<expiry>.<hmac>` of ADMIN_PASS, here for 6 hours. */
export function mintPreviewCookie(secret, nowS = Math.floor(Date.now() / 1000), ttlS = 6 * 60 * 60) {
    const expiry = nowS + ttlS;
    return `v1.${expiry}.${createHmac('sha256', secret).update(`gop-preview:${expiry}`).digest('hex')}`;
}

/** The cookies a response sets, merged into `jar` ({name: value}); one it clears (an empty value) leaves the jar. */
export function keepCookies(jar, res) {
    for (const line of res.headers.getSetCookie?.() ?? []) {
        const m = /^([^=;\s]+)=([^;]*)/.exec(line);
        if (!m) continue;
        if (m[2] === '') delete jar[m[1]]; else jar[m[1]] = m[2];
    }
    return jar;
}

const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

/**
 * One request of the journey: the jar's cookies out, the answer's cookies kept, redirects never followed (each is a
 * step's answer). A POST carries the Origin the site's cross-site check wants.
 */
export async function journeyFetch(base, path, jar, { method = 'GET', headers = {}, body, fetchFn = fetch } = {}) {
    const res = await fetchFn(base + path, {
        method, body, redirect: 'manual', signal: AbortSignal.timeout(60_000),
        headers: { 'user-agent': 'gop-journey-check', cookie: cookieHeader(jar), ...(method === 'POST' ? { origin: base } : {}), ...headers },
    });
    keepCookies(jar, res);
    return res;
}

/**
 * Sign in as the test customer. `jar` holds the cookies every request carries (the Cloudflare skip rule's
 * gop_evidence, the preview cookie while the flags are in preview) and gains the session's.
 * Returns { ok: true, proCookie, landing } ('/plus' for a Plus-only customer, '/pro' for a Pro tier), or
 * { ok: false, step, problem } naming the step that failed. Never throws.
 */
export async function journeySignIn({ base, key, jar = {}, fetchFn = fetch }) {
    const call = (path, opts) => journeyFetch(base, path, jar, { ...opts, fetchFn });
    let step = 'token';
    try {
        const tok = await call('/api/journey-token', { method: 'POST', headers: { authorization: `Bearer ${key}` } });
        if (tok.status === 404) {
            return { ok: false, step, problem: 'the site answers 404: the JOURNEY_KEY and JOURNEY_EMAIL secrets are not both set on the Worker, or this key is not the Worker\'s' };
        }
        const body = await tok.json().catch(() => null);
        if (tok.status !== 200 || !/^[0-9a-f]{64}$/.test(body?.token ?? '')) {
            return { ok: false, step, problem: `HTTP ${tok.status}${body?.error ? `: ${body.error}` : ''}` };
        }
        step = 'open the link';
        // the GET spends nothing; it hands this "browser" the nonce cookie the POST is bound to
        const page = await call(`/pro/auth?t=${body.token}`);
        if (page.status !== 200 || !jar['__Host-gop_pro_auth']) {
            return { ok: false, step, problem: `HTTP ${page.status}${jar['__Host-gop_pro_auth'] ? '' : ', no nonce cookie'}` };
        }
        step = 'sign in';
        const done = await call('/pro/auth', {
            method: 'POST', body: new URLSearchParams({ t: body.token }), headers: { 'content-type': 'application/x-www-form-urlencoded' },
        });
        const landing = done.headers.get('location') ?? '';
        if (done.status !== 303 || !jar.gop_pro || landing.startsWith('/pro/login')) {
            return { ok: false, step, problem: `HTTP ${done.status} to ${landing || 'nowhere'}${jar.gop_pro ? '' : ', no session cookie'}` };
        }
        return { ok: true, proCookie: jar.gop_pro, landing };
    } catch (e) {
        return { ok: false, step, problem: `no answer: ${e?.name ?? 'error'} ${String(e?.message ?? e).replace(/\?\S*/g, '').slice(0, 120)}` }; // no query string: one holds the token
    }
}

/**
 * Where the evidence job sends the test customer's session cookie, by what the sign-in landed on (`opens`: 'pro',
 * 'plus' or null): /plus pages, /pro ones on a Pro tier, and, for the load of a route in `plusRoutes` alone, that
 * route's own path. No other public URL gets it: 'plus-teasers' reads the Plus boards as a reader without Plus, and one
 * load serves every flag on a route.
 */
export const sessionPaths = (opens, route = '', plusRoutes = new Set()) => (opens
    ? ['/plus', ...(opens === 'pro' ? ['/pro'] : []), ...(plusRoutes.has(route.split('#')[0]) ? [route.split(/[?#]/)[0]] : [])]
    : []);

/** Whether a load of `route` carries that session: a whole path segment, as a cookie's Path matches. */
export const sessionHolds = (opens, route, plusRoutes) => sessionPaths(opens, route, plusRoutes)
    .some((p) => route === p || ['/', '?', '#'].some((c) => route.startsWith(p + c)));

/**
 * The manifest routes to load as the test customer: the ones whose entry says `viewer: 'plus'`, without their fragment.
 * A route another flag also lists without it stays a guest's load, since both flags are read from the one page.
 */
export function plusViewerRoutes(entries) {
    const wanted = new Map();
    for (const e of Object.values(entries)) {
        for (const r of e.routes) {
            const path = r.split('#')[0];
            wanted.set(path, e.viewer === 'plus' && wanted.get(path) !== false);
        }
    }
    return new Set([...wanted.keys()].filter((p) => wanted.get(p)));
}

// Session assignment can fall back to guest on a shared route. A single
// Plus manifest is enough to withhold both screenshot surfaces, even for
// a seeded local build or another flag with a different fragment. A guest
// entry asks for the same with privateShots.
export function privateShotRoutes(entries) {
    return new Set(Object.values(entries)
        .filter(entry => entry.viewer === 'plus' || entry.privateShots === true)
        .flatMap(entry => entry.routes.map(route => route.split('#')[0])));
}

/**
 * The pages the journey opens once signed in, each with the string only the signed-in, entitled render carries.
 * /account shows the plan table to a customer with one (#account-none otherwise); /plus is behind the Plus gate
 * (no entitlement: a 302 to the Plus card) and its home marks the viewer.
 */
export const JOURNEY_PAGES = [
    { name: 'account', path: '/account', expect: 'id="account-plan"' },
    { name: 'a Plus-gated page', path: '/plus', expect: 'data-plus-viewer="1"' },
];

/** One page's answer graded: null when it passes, else what is wrong. */
export function gradeJourneyPage(page, { status, body = '', location = '' }) {
    if (status >= 300 && status < 400) return `redirected to ${location || 'nowhere'}: the session or the entitlement was not accepted`;
    if (status !== 200) return `HTTP ${status}, expected 200`;
    if (!body.includes(page.expect)) return `the page lacks ${page.expect}`;
    return null;
}

/** The Discord webhook body for a failed run: what failed and where to look, never a secret or an address. */
export function journeyAlert(base, failures, runUrl) {
    const lines = failures.map((f) => `- ${f.step}: ${f.problem}`.slice(0, 300));
    return { content: [`**Signed-in journey failed on ${base}**`, ...lines, ...(runUrl ? [`Run: ${runUrl}`] : [])].join('\n').slice(0, 1900) };
}
