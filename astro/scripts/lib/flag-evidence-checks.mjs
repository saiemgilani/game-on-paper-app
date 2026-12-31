// The verdict rules of the nightly flag evidence job (scripts/flag-evidence.mjs), kept free of I/O so
// test/flagEvidenceChecks.test.ts can pin them. Spec: ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md
// §2.3; thresholds are the owner's answers to Q3 (2026-12-03).
import { createHash } from 'node:crypto';

export const CLS = Object.freeze({ pass: 0.05, warn: 0.1 });
const LCP_MS = { pass: 2500, warn: 4000 };
const RANK = { 'n/a': -1, pass: 0, warn: 1, fail: 2 };

/** the worst of several statuses ('n/a' only when every one is 'n/a', or there are none) */
export const worst = (statuses) => statuses.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'n/a');

/**
 * The season a Data API schema should hold rows for on `now`, in the producers' naming: football by the year the
 * season starts (cfb, nfl), basketball by the year it ends (2026-27 is 2027), the WNBA by its calendar year.
 * ponytail: a fixed calendar per sport; a season that starts late reads as a one-season lag (warn), never a fail.
 */
export function expectedSeason(schema, now = new Date()) {
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth() + 1;
    if (schema === 'cfb' || schema === 'nfl') return m >= 8 ? y : y - 1;
    if (schema === 'wnba' || schema === 'wnba_stats') return m >= 5 ? y : y - 1;
    return m >= 10 ? y + 1 : y; // nba, nba_stats, mbb, wbb
}

/**
 * The E1 probe for one manifest read: { schema, table, url } where url asks the Data API for the newest row. A read is
 * '<schema>/<table>' (`?order=-season&limit=1`) or '<schema>/<table>?<query>' for an endpoint that takes its own query
 * and refuses `order=-season` (game_finder): that query, which orders newest first, plus `limit=1`. A `{season}` in the
 * query is the season the schema should hold on `now` (expectedSeason), returned as `season`, so a query read can ask
 * what its page asks by default (game_finder times out without a season range); `lagUrl` asks the same of the season
 * before, read when that season is empty, so a season that starts late warns as a one-season lag like any other read.
 * `fallback` is the `?limit=1` url for a table without a season column, null for a query read (its 400 is the answer).
 */
export function readProbe(api, read, now = new Date()) {
    const [path, query] = read.split('?');
    const [schema, table] = path.split('/');
    const base = `${api}${schema}/${table}`;
    const season = query?.includes('{season}') ? expectedSeason(schema, now) : null;
    const withSeason = (s) => `${base}?${query.replaceAll('{season}', String(s))}&limit=1`;
    return {
        schema, table, season,
        url: season != null ? withSeason(season) : `${base}?${query ? `${query}&` : 'order=-season&'}limit=1`,
        lagUrl: season != null ? withSeason(season - 1) : null,
        fallback: query ? null : `${base}?limit=1`,
    };
}

/**
 * E1 for one read, from the newest row the Data API returned (readProbe's url, or its fallback for a table without a
 * season column, or its lagUrl when a season-bounded read's season is empty). `res` is { status, rows, newest,
 * season? } where newest is that row's season or undefined, and season is the last season a season-bounded read asked
 * for (readProbe), if any.
 */
export function gradeRead(schema, res, now = new Date()) {
    if (res.status !== 200) return { status: 'fail', reason: `HTTP ${res.status}` };
    if (!res.rows) return { status: 'fail', reason: res.season == null ? 'no rows in any season' : `no rows in season ${res.season}` };
    if (res.newest === undefined) return { status: 'pass', reason: 'rows present (no season column)' };
    const want = expectedSeason(schema, now);
    if (res.newest >= want) return { status: 'pass', reason: `newest season ${res.newest}` };
    const behind = want - res.newest;
    return { status: 'warn', reason: `newest season ${res.newest}, ${behind} behind ${want} (a producer lag needs a caveat naming the producer and date)` };
}

// A stable page can have zero shift. A zero paint time carries no
// production measurement. Local runs check layout only.
export function measuredVitals({ cls, lcp }, local = false) {
    return Number.isFinite(cls) && cls >= 0 && (local || (Number.isFinite(lcp) && lcp > 0));
}

/**
 * E3 for one route: CLS and LCP (ms) graded on the spec's lines; a missing number is a fail, not a pass. On a local
 * build (`local`) LCP is the runner's server and network, not a visitor's: it is recorded, and CLS alone is graded.
 */
export function gradeVitals(cls, lcp, { local = false } = {}) {
    if (!measuredVitals({ cls, lcp }, local)) return 'fail';
    const g = (v, t) => (v <= t.pass ? 'pass' : v <= t.warn ? 'warn' : 'fail');
    return local ? g(cls, CLS) : worst([g(cls, CLS), g(lcp, LCP_MS)]);
}

// ---------------------------------------------------------------- Cloudflare and the local-build fallback
/** Cloudflare's own block page (a WAF block, a browser-signature ban: a 403 without cf-mitigated) */
const CF_BLOCK_PAGE = /Cloudflare Ray ID|cf-error-details|Attention Required! \| Cloudflare/i;

/**
 * Whether a response is Cloudflare's, not the site's: its verification page (cf-mitigated), a rate limit (429), or a
 * 403 whose body is Cloudflare's block page. The site's own 403s (an entitlement check) are the page's answer.
 * `headers` has lower-cased names, as Playwright gives them.
 */
export function isChallenge({ status, headers = {}, body = '' }) {
    return 'cf-mitigated' in headers || status === 429 || (status === 403 && CF_BLOCK_PAGE.test(body));
}

/** A week's NFL Next Gen Stats board (src/utils/ngs.ts ngsBoardPath + ngsWeek); the year bound is the calendar year here. */
function ngsWeekBoard(path, week) {
    const m = /^\/nfl\/year\/(\d{4})\/ngs\/(passing|receiving|rushing)$/.exec(path);
    if (!m || !/^\d{1,2}$/.test(week ?? '')) return false;
    const season = Number(m[1]), w = Number(week);
    return season >= 2016 && season <= new Date().getUTCFullYear() && w >= 1 && w <= (season < 2021 ? 17 : 18) + 4;
}

/** Pro pages anyone may open (src/utils/pro.ts isOpenProPath): one of these landing on /pricing is a failure */
const OPEN_PRO_PATHS = ['/pro/login', '/pro/auth', '/pro/logout', '/pro/methodology'];

/**
 * Whether `route` is a page the middleware keeps behind an entitlement: a Pro page (src/utils/pro.ts isProPath) that is
 * not one of the open ones (isOpenProPath), or a Plus page (src/utils/plus.ts isPlusPath). The job holds no entitlement
 * on production.
 */
function entitlementGated(route) {
    const path = (route ?? '').split(/[?#]/)[0].replace(/\/$/, '') || '/';
    const q = new URLSearchParams((route ?? '').split('#')[0].split('?')[1] ?? '');
    // a chart builder URL plotting a Plus stat or players (src/utils/plus.ts isPlusBuilderChart, utils/chartBuilder.ts)
    if (/^(\/nfl)?\/charts\/builder$/.test(path)) {
        const plusStat = (m) => !!m && /^(early_down_EPA|nonExplosiveEpaPerPlay|line_yards|opportunity_rate|available_yards_pct|havoc)_(off|def|margin)(_pass|_rush)?(_rank)?$/.test(m);
        return q.get('entity') === 'player' || plusStat(q.get('x')) || plusStat(q.get('y'));
    }
    const pro = path === '/pro' || path.startsWith('/pro/');
    const plus = path === '/plus' || path.startsWith('/plus/');
    // the public pages 'gop-plus' gates (src/middleware.ts isPlusGatedPage), which /preview turns on
    const plusPage = /^\/year\/\d{4}\/teams\/(drive-efficiency|deserved-wins|position-defense|turnover-luck|situational)$/.test(path)
        || /^\/nfl\/year\/\d{4}\/teams\/(turnover-luck|situational|drive-efficiency|deserved-wins|position-defense)$/.test(path)
        // a week's NFL Next Gen Stats board (src/utils/ngs.ts isNgsPlusView: 2016 to the current season, weeks 1 to the
        // season's last postseason week, 17 + 4 before 2021 and 18 + 4 since); the season board stays free
        || ngsWeekBoard(path, q.get('week'))
        || /^(\/(nfl|nba|wnba|mbb|wbb))?\/search\/seasons$/.test(path) || /^(\/(nfl|nba|wnba|mbb|wbb))?\/all-time(\/|$)/.test(path)
        || /^(\/nfl)?\/search\/team-seasons$/.test(path)
        // the leaders boards' all-time and program views and the coach boards' ?view=seasons (src/utils/plus.ts
        // isAllTimeLeadersView); one season stays free
        || (/^(\/nfl)?\/leaders\/(teams|special-teams)$/.test(path)
            && (!/^20\d\d$/.test(q.get('season') ?? '') || (path.endsWith('/teams') && q.get('view') === 'programs')))
        || (/^(\/nfl)?\/coaches\/[a-z-]+$/.test(path) && q.get('view') === 'seasons')
        // the game finder of every league (src/utils/plus.ts isGameFinderPage)
        || /^(\/(nfl|nba|wnba|mbb|wbb))?\/games\/find$/.test(path)
        // several live football games on one page (src/utils/plus.ts isGameWatchPage)
        || /^(\/nfl)?\/watch$/.test(path)
        // the season Usage boards from 2005, USAGE_FIRST_SEASON (src/utils/plus.ts isUsageBoardPage; test/flagEvidenceChecks.test.ts pins it)
        || Number(/^(?:\/nfl)?\/year\/(\d{4})\/players\/usage$/.exec(path)?.[1] ?? 0) >= 2005
        // the Form page (src/utils/plus.ts isFormPlusPage), every season and the /form index
        || /^(\/nfl)?(\/year\/\d{4})?\/form$/.test(path);
    return (pro && !OPEN_PRO_PATHS.includes(path)) || plus || plusPage;
}

/**
 * Whether a load of `route` ended on the pricing page because it needs an entitlement the job does not hold: the
 * middleware answers a gated Pro or Plus page without one with a 302 to /pricing (kept on /preview). That page is not
 * the route's, so nothing measured there says anything about the flag. Any other route landing on /pricing is the
 * route's own failure, and stays one. `final` is the landed pathname, with or without the /preview prefix.
 */
export function entitlementRedirect(route, final) {
    const landed = (final ?? '').replace(/^\/preview(?=\/|$)/, '') || '/';
    // A league can keep the reader on its own pricing page. Never
    // excuse a cross-league redirect or a public route landing there.
    const league = /^\/(nfl|nba|wnba|mbb|wbb)\//.exec(route ?? '')?.[1];
    return (landed === '/pricing' || (!!league && landed === `/${league}/pricing`)) && entitlementGated(route);
}

// A loaded Turnstile widget emits two invisible console probes. Attribute only those
// exact console messages on pricing or the data report form. A challenge response, exception, failed resource
// or similarly worded first-party message is never a widget notice.
const PREVIEW_PRICING = /^\/preview(?:\/(?:nfl|nba|wnba|mbb|wbb))?\/pricing$/;
const TURNSTILE_PROBES = new Set(['%c%d font-size:0;color:transparent NaN', '%c%o font-size:0;color:transparent {}']);

export function turnstileDiagnostics(load, errors, widgetMounted) {
    const report = load.final === '/preview/report-error' && !load.redirected;
    if (!widgetMounted || load.blocked || load.status !== 200 || (!report && !PREVIEW_PRICING.test(load.final))) return { errors, notices: [] };
    const kept = errors.filter(e => {
        if (e.src || !TURNSTILE_PROBES.has(e.text)) return true;
        try {
            const url = new URL(e.url);
            return url.origin !== 'https://challenges.cloudflare.com' || !url.pathname.startsWith('/cdn-cgi/challenge-platform/');
        } catch { return true; }
    });
    const count = errors.length - kept.length;
    return { errors: kept, notices: count ? [{ text: 'Cloudflare Turnstile console probe', count }] : [] };
}

// Guest and seeded Plus loads of the same board must prove opposite things. The
// first table is the board (a glossary can contain its own table below it).
function plusBoardProblem(root, entitled) {
    if (entitled) return root.teaser || !(root.rows > 5) ? 'expected a full Plus board without a teaser' : null;
    return root.rows === 5 && root.teaser && root.links ? null : 'expected five guest rows and Plus plans and login links';
}

/**
 * The flags whose root a load looked for and did not find (`roots` from loadPage: flag -> {present} or null when the
 * flag has no root to find).
 */
export function missingRoots(roots = {}) {
    return Object.entries(roots).filter(([, r]) => r && r.present === false).map(([f]) => f);
}

/**
 * Third-party asset hosts whose 429 is the runner's, not the page's: every load comes from one runner IP, which an image
 * CDN can rate-limit where a visitor's browser never is. Named, not "any other host": a first-party API on another host
 * (the Data API, the processor) answering 429 leaves an island empty, and that stays the page's fault.
 * ponytail: one CDN today; a new one fails E2 with its URL named, and goes here once it is seen to be the runner's.
 */
const RUNNER_THROTTLED_HOSTS = /(^|\.)espncdn\.com$/;

// Never serialize a stack. Only its first HTTP script location is useful.
export function pageException(error) {
    const at = String(error.stack ?? '').split('\n').slice(1).join('\n')
        .match(/(https?:\/\/[^\s)]+):(\d+):\d+\)?(?:\s|$)/);
    return { text: String(error.message ?? error).slice(0, 200), src: 'pageerror',
        url: at?.[1] ?? '', line: at ? Number(at[2]) - 1 : undefined };
}

function resourceName(location) {
    try {
        const u = new URL(location);
        return ['https:', 'http:'].includes(u.protocol) ? u.origin + u.pathname : '';
    } catch { return ''; }
}

/**
 * Split a load's console errors into the page's own and a third-party CDN's rate limit. Chrome logs a failed resource
 * as "Failed to load resource: ... status of 429", with the resource's URL as the message's location. Only a 429 from
 * a RUNNER_THROTTLED_HOSTS host is set aside; every other error stays the page's. `errors` are { text, url } (url may
 * be empty); returns { errors: text[], throttled: url[] }. A failed resource kept as an error names its URL (Chrome's
 * text does not), so the card says which request failed.
 */
export function splitThrottled(errors) {
    // The error remains blocking. Attribute scripts without publishing URL
    // credentials, query strings, inline document paths or source contents.
    function attributed(e) {
        if (failedLoad(e) && e.url) return `${e.text} ${resourceName(e.url)}`.trimEnd();
        if (!e.url) return e.text;
        try {
            const url = new URL(e.url);
            if (!['https:', 'http:'].includes(url.protocol)) return e.text;
            const file = url.pathname.split('/').pop();
            const script = /^[a-z0-9._-]{1,120}\.m?js$/i.test(file) ? '/' + file : '';
            const line = Number.isInteger(e.line) && e.line >= 0 ? ':' + (e.line + 1) : '';
            return `${e.text} [${url.host}${script}${line}]`;
        } catch { return e.text; }
    }
    const host = (u) => { try { return new URL(u).host; } catch { return ''; } }; // host, with any port: only the CDN's default ports match
    const failedLoad = (e) => /^Failed to load resource: /.test(e.text);
    const throttled = errors.filter((e) => failedLoad(e) && /status of 429\b/.test(e.text) && RUNNER_THROTTLED_HOSTS.test(host(e.url)));
    return {
        errors: errors.filter((e) => !throttled.includes(e)).map(attributed),
        throttled: throttled.map((e) => resourceName(e.url)),
    };
}

/**
 * Errors only the page's own error beacon saw. The site reports a window `error` or an unhandled rejection to
 * /api/client-log (components/Scripts.astro); the evidence browser keeps those beacons instead of sending them. Some
 * of what a window `error` reports never reaches Playwright's pageerror or the console, so this is the only record.
 * `bodies` are the beacons' JSON texts; `seen` the load's { text, src } errors so far. A js_error already recorded by
 * pageerror (src 'pageerror') is not counted twice. ResizeObserver's loop notice, the whole message and nothing more,
 * is set aside as a notice: the browser reports it for a resize it deferred to the next frame and never logs it to the
 * console. Each notice keeps its count, so a loop that fires every frame stays visible on the card.
 * Returns { errors: { text, url }[], notices: { text, count }[] }.
 */
// an error's identity: its message without the prefixes the beacon adds (Uncaught, unhandledrejection:, TypeError: ...),
// cut as pageerror's text is, so a beacon and a pageerror report of one error compare equal and two errors never do
const errorIdentity = (t) => String(t).replace(/^Uncaught /, '').replace(/^unhandledrejection: /, '').replace(/^[A-Za-z]*Error: /, '').slice(0, 200).trim();
const RESIZE_OBSERVER_NOTICE = /^ResizeObserver loop (completed with undelivered notifications|limit exceeded)\.?$/;
export function beaconErrors(bodies, seen = []) {
    const known = new Set(seen.filter((e) => e.src === 'pageerror').map((e) => errorIdentity(e.text)).filter(Boolean));
    const errors = [];
    const notices = new Map();
    for (const body of bodies) {
        let ev;
        try { ev = JSON.parse(body); } catch { continue; }
        if (ev?.type !== 'js_error') continue;
        const name = String(ev.name ?? '').replace(/^Uncaught /, '');
        if (RESIZE_OBSERVER_NOTICE.test(name)) { notices.set(name, (notices.get(name) ?? 0) + 1); continue; }
        if (known.has(errorIdentity(name))) continue;
        errors.push({ text: `js error (from the page's error beacon): ${name}`.slice(0, 200), url: '' });
    }
    return { errors, notices: [...notices].map(([text, count]) => ({ text, count })) };
}

/** Lighthouse's refusal of a non-2xx document ("... (Status code: 403)") when Cloudflare sent it */
export const lighthouseChallenged = (message = '') => /Status code: (403|429)\b/.test(message);

/**
 * the manifest sources a local build has empty: its KV and R2 bindings are local, filled only with the fixtures for
 * `seeded` (scripts/lib/local-store-fixtures.mjs SEEDED_SOURCES, when the seed ran)
 */
export const localStores = (entry, seeded = []) => (entry.sources ?? []).filter((s) => /^(KV|R2):/.test(s) && !seeded.includes(s));

/**
 * E2 on a local build for a page that reads KV or R2. A failed navigation, a non-200 answer or a redirect off the
 * preview surface fails it, as anywhere. What the page shows cannot be judged (an empty store can render a clean
 * empty state or a missing root), so the rest is not measured, never a pass.
 */
export function gradeLocalStoreLoads(loads, stores) {
    const hard = loads.filter((l) => l.ok === false && l.problems.some((p) => /^(HTTP \d|left the preview surface|navigation failed)/.test(p)));
    const where = (xs) => xs.map((x) => `${x.route} @ ${x.device}: ${x.problems.join(', ')}`).join('; ');
    if (hard.length) return { status: 'fail', reason: where(hard) };
    const soft = loads.filter((l) => l.ok === false);
    return { status: undefined, reason: `not measured: the page reads ${stores.join('; ')}, empty in a local build${soft.length ? `. Seen: ${where(soft)}` : ''}` };
}

/**
 * Why a production run moves to the local build, or null when it does not. One method per run: any page load still
 * challenged after its retries, or any Lighthouse path whose every run was challenged, sends the whole run there.
 * `loads` are page-phase loads ({ url, status, blocked }); `paths` maps a Lighthouse path to { blocked, status }.
 */
/** @param {{loads?: Array<{url: string, status: number, blocked: boolean}>, paths?: object, bypass?: boolean}} options */
export function fallbackReason({ loads = [], paths = {}, bypass = false }) {
    const how = bypass ? 'even with the bypass cookie' : 'and no bypass cookie was set (secret CF_EVIDENCE_BYPASS)';
    const name = (xs) => xs.slice(0, 3).join(', ') + (xs.length > 3 ? `, +${xs.length - 3} more` : '');
    const blocked = loads.filter((l) => l.blocked);
    if (blocked.length) {
        const statuses = [...new Set(blocked.map((l) => l.status))].join('/');
        return `Cloudflare challenged ${blocked.length} of ${loads.length} page loads (HTTP ${statuses}: ${name(blocked.map((l) => new URL(l.url).pathname))}) ${how}`;
    }
    const lh = Object.entries(paths).filter(([, m]) => m.blocked);
    if (lh.length) return `Cloudflare challenged every Lighthouse run on ${lh.length} of ${Object.keys(paths).length} paths (${name(lh.map(([p]) => p))}) ${how}`;
    return null;
}

/** the median of the finite numbers, or null */
export function median(xs) {
    const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = v.length >> 1;
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * E4: a test covers a flag when it names it and turns flags on (a preview or override switch); a test that only
 * names it is a warn. The manifest's own test names every flag through FLAGS, never as a literal, so it never counts.
 */
export function testCoverage(flag, files) {
    const named = new RegExp(`['"\`]${flag.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}['"\`]`);
    // how the suite turns flags on: render locals (preview / flagOverrides), a features mock, or withFlags
    const turnsOn = /flagOverrides|preview:\s*true|locals\.preview\s*=\s*true|withFlags\(|vi\.mock\([^)]*utils\/features/;
    const naming = files.filter((f) => named.test(f.text));
    return { covering: naming.filter((f) => turnsOn.test(f.text)).map((f) => f.path), naming: naming.map((f) => f.path) };
}

/** PR numbers from squash-merge subjects ("feat(x): thing (#613)") */
export const prsFromSubjects = (subjects) =>
    [...new Set(subjects.flatMap((s) => [...s.matchAll(/\(#(\d+)\)\s*$/g)].map((m) => Number(m[1]))))].sort((a, b) => a - b);

/**
 * What the automated checks say before any human input: 'incomplete' when a check never ran or a screenshot is
 * missing, 'failing' on any blocking fail (E1, E2, E3, E4), else 'passing'. Gates (E8) and notes (E9) live in the
 * admin store and are joined in by the Flags tab.
 */
export function automatedState(checks, shotsComplete) {
    const blocking = ['E1', 'E2', 'E3', 'E4'];
    if (!shotsComplete || blocking.some((k) => !checks[k]?.status)) return 'incomplete';
    return blocking.some((k) => checks[k].status === 'fail') ? 'failing' : 'passing';
}

/**
 * What a flag does, in its own words: the first paragraph of the `//` comment directly above its `'<flag>': ...` entry
 * in its owner file (a bare `//` line ends a paragraph; later ones are notes such as a promotion checklist), joined into
 * one line. The ready-to-proof email quotes it. null when the entry has no comment above it.
 */
export function flagSummary(featuresSrc, flag) {
    const lines = featuresSrc.replace(/\r\n/g, '\n').split('\n');
    const at = lines.findIndex((l) => l.trimStart().startsWith(`'${flag}':`));
    if (at < 0) return null;
    let top = at;
    while (top > 0 && lines[top - 1].trimStart().startsWith('//')) top--;
    const first = [];
    for (const l of lines.slice(top, at).map((x) => x.trim().replace(/^\/\/\s?/, ''))) {
        if (!l.trim()) { if (first.length) break; continue; }
        first.push(l);
    }
    const text = first.join(' ').replace(/\s+/g, ' ').trim();
    return text || null;
}

/**
 * The verdict digest: SHA-256 over each check's status, the sorted PR list, the caveat-note revision and the gates'
 * state. Raw numbers stay out, so CLS 0.010 -> 0.012 keeps a vote; a pass becoming a warn does not. A card from a
 * local build (`method` 'local-build') grades less (no LCP, no KV/R2 pages), so its digest differs from a production
 * card with the same statuses: a vote cast on one never carries to the other. A production card's digest is unchanged.
 */
/** @param {string | null} [noteRev] */
export function verdictDigest(checks, prs, noteRev = null, gates = {}, method = 'production-preview') {
    const statuses = Object.fromEntries(Object.keys(checks).sort().map((k) => [k, checks[k].status]));
    const g = Object.fromEntries(Object.keys(gates).sort().map((k) => [k, gates[k]]));
    const body = JSON.stringify({ statuses, prs: [...new Set(prs)].sort((a, b) => a - b), noteRev, gates: g,
        ...(method && method !== 'production-preview' ? { method } : {}) });
    return createHash('sha256').update(body).digest('hex');
}

// The public and preview screenshots are shared across flags. A paid panel
// needs its own, unrecorded root check on the exact manifest game or cap URL.
export function panelTier(flag, route) {
    if (['nba-team-cap-sheet', 'nba-cap-value'].includes(flag) && /^\/nba\/team\/\d+\/cap$/.test(route)) return 'plus';
    if (flag === 'nfl-props' && /^\/nfl\/game\/\d+$/.test(route)) return 'pro';
    if (['bball-lines', 'bball-props'].includes(flag) && /^\/(nba|wnba|mbb)\/game\/\d+$/.test(route)) return 'pro';
    return null;
}

export function panelSessionPath(base, flag, opens, route) {
    const tier = panelTier(flag, route);
    if (base !== 'https://gameonpaper.com' || !tier || !opens) return null;
    if (opens !== 'pro' && !(tier === 'plus' && opens === 'plus')) return null;
    return '/preview' + route;
}

export function panelSelector(flag) {
    if (flag === 'nba-team-cap-sheet') return '#nba-cap-grid';
    if (flag === 'nba-cap-value') return '#nba-cap-grid [data-flag="nba-cap-value"]';
    if (flag === 'bball-lines') return '#lines-body';
    if (flag === 'bball-props' || flag === 'nfl-props') return '#player-props';
    return null;
}

// Chromium accepts a host-only URL together with an exact cookie path.
// Playwright's addCookies(url) alone would infer the parent directory.
export function panelCookie(path, value) {
    return { name: 'gop_pro', value, url: 'https://gameonpaper.com' + path, path,
        secure: true, httpOnly: true, sameSite: 'Lax' };
}

export function onPreview(path) {
    return path === '/preview' || !!path?.startsWith('/preview/');
}

// Only allow bounded classifications through the paid result boundary.
// Do not spread browser metadata into evidence cards, even on failures.
function privateInsights({ cors, failed, response }) {
    return {
        cors: cors === true, failed: failed === true,
        response: response ? {
            status: Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : null,
            allowed: ['any', 'site', 'absent'].includes(response.allowed) ? response.allowed : 'other',
            challenge: response.challenge === true, redirect: response.redirect === true,
        } : null,
    };
}

// Only counts and fixed diagnostics can leave the private browser context.
export function panelResult(load, route) {
    return {
        url: 'https://gameonpaper.com/preview' + route, // requested path for the challenge diagnostic
        status: load.status, blocked: load.blocked, roots: load.roots,
        ...(load.root_retry ? { root_retry: { missing: load.root_retry.missing } } : {}),
        ...(load.insights ? { insights: privateInsights(load.insights) } : {}),
        // Count only resource responses already classified by splitThrottled.
        // Never copy the paid page's resource paths, even without query strings.
        ...(Array.isArray(load.throttled) && load.throttled.length ? { redacted_429s: load.throttled.length } : {}),
        final: !load.redirected && load.final === '/preview' + route.split(/[?#]/)[0] ? load.final : 'unexpected destination',
        error: load.error ? 'paid page did not load' : undefined,
        errors: (load.errors ?? []).map(() => 'paid page console error'),
    };
}

export function throttledNote(loads) {
    const urls = [...new Set(loads.flatMap((x) => x.throttled ?? []))];
    const count = loads.reduce((n, x) => n + (x.redacted_429s ?? 0), 0);
    const redacted = count ? ` (${count} private resource 429 responses excluded, URLs withheld)` : '';
    if (!urls.length) return redacted;
    const hosts = [...new Set(urls.map((u) => { try { return new URL(u).host; } catch { return u; } }))];
    return ` (${urls.length} resources from ${hosts.join(', ')} answered the runner 429 and are not counted)` + redacted;
}

// Middleware deliberately bounces /preview/admin/* before preview auth.
// A healthy login page cannot prove that the owner exercised the account flow.
export function ownerRoute(route) {
    return route === '/admin/login' || route === '/admin/access?admin_view=preview' || route === '/admin/flag-lifecycle?admin_view=preview'
        || route === '/admin/dataset-impact?admin_view=preview';
}

export function ownerLoginRedirect(route, load) {
    return ownerRoute(route) && load.final === '/admin/login' && load.status === 200
        && !load.error && !load.blocked && !load.errors?.length;
}

// E2 only. Do not use the destination's root as evidence for a gated page.
// An unavailable tier is unmeasured only if the guest response is healthy.
export function previewLoad(flag, route, device, guest, options) {
    const tier = panelTier(flag, route);
    const { paid, seeded } = options;
    // Plus finders use the main preview load instead of an isolated paid panel.
    // Never export raw errors, destinations, notices or resource URLs from it.
    // Signed-out probes still need their original league pricing redirect.
    // A guest page with privateShots has no entitlement and no such redirect, and keeps its text back the same way.
    const load = guest && options.privateRoute && (options.entitled || !guest.pricingRedirect) ? panelResult(guest, route) : guest;
    const shared = gradePage(flag, route, device, load ?? { error: 'not loaded' }, options, tier, seeded);
    // Only exact game and cap panel routes have private probes. Never substitute
    // a paid result for a public board, or let it hide a failed guest load.
    if (!tier || !paid || seeded || shared.ok === false) return shared;
    const probe = gradePage(flag, route, device, paid, options, tier, true);
    return guest.blocked && probe.ok !== false ? shared : probe;
}

function gradePage(flag, route, device, load, { selector, board, entitled }, tier, paidPanel) {
    const root = load.roots?.[flag];
    const result = { route, device, http: load.status ?? 0, errors: load.errors ?? [],
        ...(load.insights ? { insights: load.insights } : {}),
        ...(load.throttled?.length ? { throttled: load.throttled } : {}),
        ...(load.redacted_429s ? { redacted_429s: load.redacted_429s } : {}),
        ...(load.notices?.length ? { notices: load.notices } : {}),
        ...(load.shot_error ? { shot_error: load.shot_error } : {}),
        ...(load.root_retry?.missing.includes(flag) ? { root_retry: load.root_retry } : {}) };
    const unknown = reason => ({ ...result, ok: null, problems: [`not measured: ${reason}`] });
    if (load.blocked) return unknown(`Cloudflare answered HTTP ${load.status}`);
    if (ownerLoginRedirect(route, load)) return unknown('preview redirects to admin login by design; owner verification required');

    const problems = [];
    if (load.error) problems.push(`navigation failed: ${load.error}`);
    else {
        if (load.status !== 200) problems.push(`HTTP ${load.status}`);
        if (ownerRoute(route)) problems.push('expected the owner login redirect to /admin/login');
        else if (!onPreview(load.final)) problems.push(`left the preview surface for ${load.final}`);
        if (['nba-team-cap-sheet', 'nba-cap-value'].includes(flag) && load.status === 404) {
            problems.push('verify NBA_CAP_DATA_TOKEN access, the current release and the requested team');
        }
        if (result.errors.length) problems.push(`${result.errors.length} console errors: ${result.errors[0]}`);
        const target = '/preview' + route.split(/[?#]/)[0];
        const expectsBoard = flag === 'plus-teasers' || board;
        if (PREVIEW_PRICING.test(load.final) && load.final !== target) {
            if (load.pricingRedirect && !entitled && !expectsBoard && entitlementRedirect(route, load.final)) {
                if (!problems.length) return unknown(`needs an entitlement the job does not hold (redirected to ${load.final})`);
            } else problems.push(`unexpected redirect to ${load.final}`);
        } else if ((tier || expectsBoard || flag === 'gop-plus' || PREVIEW_PRICING.test(target) || target === '/preview/report-error') && (load.redirected || load.final !== target)) {
            problems.push('unexpected preview destination');
        } else if (tier && !paidPanel) {
            if (!root) problems.push('guest panel was not checked');
            else if (root.present) problems.push(`${tier} panel exposed to a guest`);
            if (!problems.length) return unknown(`needs a verified ${tier} test session`);
        } else if (selector !== null && !root?.present) problems.push(`no ${tier ? panelSelector(flag) : selector}`);
        else if (board) {
            const problem = plusBoardProblem(root, entitled);
            if (problem) problems.push(problem);
        } else if (tier && root?.present && !root.tables) problems.push('panel rendered without its data table');
        else if (root?.tables && !root.rows) problems.push('a table with no rows');
    }
    return { ...result, ok: !problems.length, problems };
}
