// The nightly flag evidence job (.github/workflows/flag-evidence.yml): one evidence card per 'preview' flag in
// src/utils/flagEvidence.ts, written as <out>/<flag>/evidence.json plus shared screenshots and an index.json.
// Spec: ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md §2 (checks E1-E6, E10; the Flags tab joins
// in gates, notes and votes from the admin store).
//
//   SDV_AUTH_TOKEN=... ADMIN_PASS=... GH_TOKEN=... node scripts/flag-evidence.mjs --out ../evidence [--flags a,b]
//     [--base https://gameonpaper.com] [--runs 3] [--no-browser]
//
// Pages are read on production through the uncacheable /preview surface, with a preview cookie minted here from
// ADMIN_PASS (the same HMAC as src/utils/preview.ts mintPreviewCookie, but expiring in 6 hours), set HttpOnly in the
// browser's cookie jar for BASE's host only. Each unique route is loaded once per device and checked for every flag
// that lists it. The cards are written once before the Lighthouse phase and again after it, so a run that dies there
// still leaves E1, E2, E4-E6 (E3 then reads as not measured). The job exits non-zero only when it could not run (a
// usage error, no ADMIN_PASS, or production refusing every preview load); failing flags are data, not a job failure.
//
// Cloudflare challenges datacenter clients. With FLAG_EVIDENCE_BYPASS set (the workflow's CF_EVIDENCE_BYPASS secret),
// every production request carries it as the host-only cookie gop_evidence, which the owner's WAF skip rule matches.
// When Cloudflare still challenges the run after retries (any page load, or every Lighthouse run of a path), the script
// writes no cards and exits 3 (FALLBACK_EXIT): the workflow then builds this commit, serves it on the runner and runs
// the script again with --base http://127.0.0.1:4321. A localhost base makes the cards' method 'local-build' (else
// 'production-preview'); there LCP is not graded (the runner's, not a visitor's). A local build's KV and R2 hold only the
// synthetic fixtures scripts/seed-local-stores.mjs writes (FLAG_EVIDENCE_SEEDED=1; lib/local-store-fixtures.mjs): a page
// reading only seeded sources is graded, and one reading any other KV or R2 source leaves E2 not measured.
import { flagSource } from './lib/flag-sources.mjs';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { flagHistory } from './lib/flag-history.mjs';
import { liveGame, reviewQueue, reviewSummary, routeOrder } from './lib/evidence-review.mjs';
import { seasonReport, seriesEvidence, wnbaEvidence } from './lib/basketball-season-report.mjs';
import { expectedSeason } from './lib/flag-evidence-checks.mjs';
import { checkUsage } from './lib/usage-parity.mjs';
import { dataReadPacer } from './lib/evidence-pacing.mjs';
import { deploymentTracker } from './lib/evidence-deployment.mjs';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { delimiter, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { evidenceRegistry, manifestDigest } from './lib/evidence-registry.mjs';
import { launchOptions, loadChromium, slugger } from './lib/browser.mjs';
import { checkSample } from './lib/evidence-samples.mjs';
import { FIXTURE_EMAIL, SEEDED_SOURCES, mintProCookie } from './lib/local-store-fixtures.mjs';
import { journeySignIn, mintPreviewCookie, sessionHolds, sessionPaths } from './lib/journey.mjs';
import {
    automatedState, beaconErrors, entitlementRedirect, fallbackReason as whyFallBack, flagSummary, gradeLocalStoreLoads, gradeRead, gradeVitals, isChallenge,
    lighthouseChallenged, localStores, median, missingRoots, onPreview, ownerLoginRedirect, ownerRoute, pageException, panelCookie, panelResult, panelSelector, panelSessionPath, panelTier, readProbe, splitThrottled, testCoverage, verdictDigest, worst,
} from './lib/flag-evidence-checks.mjs';

const ASTRO = fileURLToPath(new URL('..', import.meta.url));
const { values: opt } = parseArgs({
    options: {
        out: { type: 'string' }, flags: { type: 'string' }, base: { type: 'string', default: 'https://gameonpaper.com' },
        runs: { type: 'string', default: '3' }, 'no-browser': { type: 'boolean', default: false },
    },
});
if (!opt.out) { console.error('usage: node scripts/flag-evidence.mjs --out <dir> [--flags a,b] [--base url] [--runs 3] [--no-browser]'); process.exit(2); }
const OUT = resolve(opt.out);
const BASE = opt.base.replace(/\/+$/, '');
const LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(BASE).hostname);
// which surface produced the cards: production's /preview, or a production build of this commit served on this machine
const METHOD = LOCAL ? 'local-build' : 'production-preview';
const BYPASS = LOCAL ? '' : (process.env.FLAG_EVIDENCE_BYPASS ?? '').trim();
const FALLBACK_EXIT = 3;
const RUNS = Math.max(1, Number(opt.runs) || 3);
const POOL = Math.max(1, Number(process.env.FLAG_EVIDENCE_CONCURRENCY) || 2);
/** the tallest shot taken after Chrome failed to encode the whole page: JPEG stops at 65,535 px a side */
const SHOT_MAX_PX = 65_000;
const REPO = process.env.GITHUB_REPOSITORY ?? 'saiemgilani/game-on-paper-app';
const say = (m) => console.log(`[flag-evidence] ${m}`);
const now = new Date();

// ---------------------------------------------------------------- the manifest (TypeScript, loaded through vite)
const { FLAG_EVIDENCE, FLAGS, UNKNOWN, API, flagGroups } = await evidenceRegistry(ASTRO);

// each flag's own comment in its owner file, carried on its card and index entry (what the ready-to-proof email says it does)
const FEATURES_SRC = flagSource(ASTRO);
const previewFlags = Object.keys(FLAGS).filter(f => FLAGS[f] === 'preview');
const wanted = opt.flags ? opt.flags.split(',').map((s) => s.trim()).filter(Boolean) : previewFlags;
const missing = wanted.filter((f) => !FLAG_EVIDENCE[f]);
if (missing.length) { console.error(`not in the manifest: ${missing.join(', ')}`); process.exit(2); }
const flags = wanted.filter((f) => FLAGS[f] === 'preview');
if (opt.flags && !flags.length) { console.error('No preview flags selected'); process.exit(2); }
// none left in preview (all promoted): an empty index, so the published set empties too
if (!flags.length) say('no preview flag to check');
const entries = Object.fromEntries(flags.map((f) => [f, FLAG_EVIDENCE[f]]));
let liveRoute = null;
if (entries['bball-latest-strip'] && !opt['no-browser']) {
    // This endpoint is public. Do not use getJson, whose default is the Data API credential.
    try {
        const score = await fetch('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard', { signal: AbortSignal.timeout(5000) });
        if (score.ok) liveRoute = liveGame(await score.json());
    } catch { say('No live schedule available for the latest strip'); }
    const strip = entries['bball-latest-strip'];
    if (strip.routes.includes(liveRoute)) liveRoute = null;
    if (liveRoute) entries['bball-latest-strip'] = { ...strip, routes: [liveRoute, ...strip.routes] };
}
const digest = (f) => manifestDigest(FLAG_EVIDENCE[f]);
// Order work only. Never reuse measurements from another deployment.
const previous = process.env.FLAG_EVIDENCE_PREVIOUS;
const last = previous && existsSync(previous) ? JSON.parse(readFileSync(previous, 'utf8')).flags : {};
const changed = flags.filter(f => last?.[f]?.manifestDigest !== digest(f));
const routes = routeOrder(entries, changed);
// The scheduled game may finish before a long page pass reaches it.
if (liveRoute) routes.unshift(...routes.splice(routes.indexOf(liveRoute), 1));
const stem = slugger(routes);
say(`${flags.length} flags, ${routes.length} unique routes, base ${BASE}`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// small concurrency pool
async function pool(items, n, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
    }));
    return out;
}

// ---------------------------------------------------------------- E1: Data API and release support
const auth = process.env.SDV_AUTH_TOKEN ? { Authorization: `Bearer ${process.env.SDV_AUTH_TOKEN}` } : {};
// A 5xx or a dropped connection is retried after 10 s, then 30 s: the Data API answered 502/503 to most reads for a few
// minutes on 2026-12-05 (08:22Z) and every read graded fail, where the same reads answered 200 an hour later. One that
// still fails after the waits is graded on that answer. The waits are bounded: a timed-out read (60 s) is not retried,
// none is retried within 15 minutes of FLAG_EVIDENCE_DEADLINE, and once 3 reads in a row fail after every retry the API
// counts as down and later reads get one try each, so an outage costs the run minutes, not its cards.
const READ_RETRY_MS = [10_000, 30_000];
const nearDeadline = () => Date.now() > (Number(process.env.FLAG_EVIDENCE_DEADLINE) * 1000 || Infinity) - 15 * 60_000;
let readsExhausted = 0;
const pace = dataReadPacer();
async function getJson(url, headers = auth) {
    // GitHub and the Data API have independent rate limits.
    const data = url.startsWith(API);
    for (let attempt = 0; ; attempt++) {
        let out;
        let timedOut = false;
        try {
            if (data && !await pace.start()) return { status: 0, body: null, text: 'Data API cooldown exceeds evidence budget' };
            const r = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
            if (data && r.status === 429) pace.limited(r.headers.get('retry-after'), READ_RETRY_MS[attempt] ?? 30_000);
            const text = await r.text();
            let body = null; try { body = JSON.parse(text); } catch { /* not JSON */ }
            out = { status: r.status, body, text: text.slice(0, 300) };
        } catch (e) {
            timedOut = e?.name === 'TimeoutError';
            out = { status: 0, body: null, text: String(e?.message ?? e) };
        }
        if (data && out.status === 429) {
            if (nearDeadline() || attempt >= READ_RETRY_MS.length || pace.stopped) return out;
            say('Data API rate limited a read. Waiting before retry.');
            continue;
        }
        if (out.status !== 0 && out.status < 500) { readsExhausted = 0; return out; }
        if (attempt >= READ_RETRY_MS.length) { readsExhausted++; return out; }
        if (timedOut || readsExhausted >= 3 || nearDeadline()) return out;
        await new Promise((r) => setTimeout(r, READ_RETRY_MS[attempt]));
    }
}
const meta = (await getJson(`${API}meta`)).body?.datasets ?? {};
const reads = [...new Set(flags.flatMap((f) => entries[f].reads))].filter((r) => r !== UNKNOWN);
// two at a time: these are the heaviest reads the job makes (`order=-season` on the largest tables, 4-6 s each)
const readResults = Object.fromEntries(await pool(reads, 2, async (read) => {
    const { schema, table, url, lagUrl, fallback, season } = readProbe(API, read, now);
    let r = await getJson(url);
    let seasonless = false;
    let asked = season;
    // a table with no season column answers 400 "unknown order column": read any row instead
    if (fallback && r.status === 400 && /order column/.test(r.text)) { seasonless = true; r = await getJson(fallback); }
    // a season-bounded read whose season is empty (not started yet): the season before grades it as a lag
    if (lagUrl && r.status === 200 && !(r.body?.data?.length > 0)) { asked = season - 1; r = await getJson(lagUrl); }
    const rows = Array.isArray(r.body?.data) ? r.body.data : [];
    const newest = seasonless || rows[0]?.season == null ? undefined : Number(rows[0].season);
    const grade = gradeRead(schema, { status: r.status, rows: rows.length > 0, newest, season: asked }, now);
    return [read, { read, http: r.status, newest_season: newest ?? null, ingested_at: meta[`${schema}.${table}`] ?? null, ...grade }];
}));
// The NFL season board and player tiles share one release. A current year
// alone cannot distinguish a regular-season leaderboard from one counting August.
const usageRead = readResults['nfl/usage_players'];
const usageParity = [];
if (usageRead) {
    // Keep the first contaminated season covered even after the next rollover.
    const seasons = new Set([2025, 2026]);
    if (Number.isInteger(usageRead.newest_season) && usageRead.newest_season > 2026) seasons.add(usageRead.newest_season);
    for (const season of seasons) usageParity.push(await checkUsage(API, season, getJson));
}
// A current season marker can be a placeholder. Require every eligible final and its
// team/player rows. Keep the normal freshness grades, including previous-season warnings.
const seriesChecks = [];
if (flags.includes('bball-series')) {
    for (const league of ['nba', 'wnba', 'mbb', 'wbb']) {
        const current = expectedSeason(league, now);
        for (const season of [current - 1, current]) {
            const report = await seasonReport(league, season, current, meta, path => getJson(API + path), false);
            seriesChecks.push(seriesEvidence(report));
        }
    }
}
const wnbaChecks = new Map();
for (const flag of ['bball-two-for-one', 'wnba-play-styles']) {
    if (flags.includes(flag)) wnbaChecks.set(flag, await wnbaEvidence(flag, path => getJson(API + path)));
}
const samples = flags.flatMap(flag => (entries[flag].samples ?? []).map(sample => ({ flag, sample })));
const sampleResults = await pool(samples, 2, async ({ flag, sample }) => ({
    flag, result: await checkSample(API, sample, getJson),
}));
if (pace.stopped) say('Data API cooldown exceeded the retry budget. Remaining reads are unverified.');
say(`E1: ${reads.length} reads and ${samples.length} route samples checked`);

const gh = process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}`, Accept: 'application/vnd.github+json' } : {};
const releaseTags = [...new Set(flags.flatMap((f) => entries[f].releases ?? []))];
const releaseResults = Object.fromEntries(await pool(releaseTags, 4, async (tag) => {
    const r = await getJson(`https://api.github.com/repos/sportsdataverse/sportsdataverse-data/releases/tags/${encodeURIComponent(tag)}`, gh);
    const assets = r.body?.assets?.length ?? 0;
    return [tag, { tag, status: r.status === 200 && assets > 0 ? 'pass' : 'fail', reason: r.status === 200 ? `${assets} assets` : `HTTP ${r.status}` }];
}));

function e1(flag) {
    const e = entries[flag];
    if (e.reads.includes(UNKNOWN)) return { status: 'fail', reason: `reads not traced yet: ${e.todo ?? 'see the manifest'}`, reads: [], releases: [] };
    const rs = e.reads.map((r) => readResults[r]);
    if (flag === 'bball-series') rs.push(...seriesChecks);
    if (wnbaChecks.has(flag)) rs.push(wnbaChecks.get(flag));
    if (usageRead && e.reads.includes(usageRead.read)) rs.push(...usageParity);
    rs.push(...sampleResults.filter(s => s.flag === flag).map(s => s.result));
    const rel = (e.releases ?? []).map((t) => releaseResults[t]);
    if (!rs.length && !rel.length) return { status: 'n/a', reason: `no Data API reads (${(e.sources ?? []).join('; ')})`, reads: [], releases: [] };
    const status = worst([...rs, ...rel].map((x) => x.status));
    const bad = [...rs, ...rel].filter((x) => x.status !== 'pass');
    return { status, reason: bad.length ? bad.map((x) => `${x.read ?? x.tag}: ${x.reason}`).join('; ') : `${rs.length} reads current`, reads: rs, releases: rel };
}

// ---------------------------------------------------------------- E2, E3, E5: the pages
const DEVICES = [{ name: 'mobile', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }];
const selectorOf = (flag, route) => entries[flag].selectors?.[route] ?? (entries[flag].selector === undefined ? `[data-flag="${flag}"]` : entries[flag].selector);
const flagsOn = Object.fromEntries(routes.map((r) => [r, flags.filter((f) => entries[f].routes.includes(r))]));
const panels = new Map();
const pages = {};   // route -> { preview: {device: load}, public: {device: load} }
const vitals = {};  // route -> { cls, lcp, runs, error? }
let cookie = null;
// a local build whose stores scripts/seed-local-stores.mjs filled (the workflow says so): the fixture Pro viewer's
// gop_pro cookie, minted from the build's throwaway PRO_COOKIE_SECRET, and the manifest sources the fixtures fill.
// Without the secret the fixture viewer can't sign in, so the build counts as unseeded (those pages not measured).
const SEEDED = LOCAL && process.env.FLAG_EVIDENCE_SEEDED === '1' && !!process.env.PRO_COOKIE_SECRET;
if (LOCAL && process.env.FLAG_EVIDENCE_SEEDED === '1' && !SEEDED) console.warn('FLAG_EVIDENCE_SEEDED=1 without PRO_COOKIE_SECRET: treating the build as unseeded');
let proCookie = null;
// what production's test-customer session opens: 'pro' (/plus and /pro pages: a Pro tier), 'plus' (/plus pages only), or
// null (no session)
let sessionOpens = null;
let lighthouseDone = false;
// On production the session is the test customer's, signed in as the nightly journey does (lib/journey.mjs, the
// JOURNEY_KEY secret; the Worker holds the same key and the customer's address). Unset, or a sign-in that fails:
// no session, and gated pages stay not measured, as before.
const JOURNEY_KEY = LOCAL ? '' : (process.env.JOURNEY_KEY ?? '').trim();
// the seeded build's fixture viewer opens every gated page; the test customer's cookie goes only where
// lib/journey.mjs sessionPaths says
const holds = (route) => (SEEDED ? !!proCookie : sessionHolds(sessionOpens, route));
// a gated Pro or Plus page sent to /pricing because the job holds no entitlement for it: not measured. With a session
// that opens the page, the same redirect is the page's failure (the cookie check or entitlement broke).
const unentitled = (route, final) => !holds(route) && entitlementRedirect(route, final);
// a root the flag's own entry says may be absent from its sample page (live only, or a known gap with a todo): its
// absence is the entry's to explain, never a reason to load the page again
const rootExpected = (flag) => !entries[flag]?.todo && !(entries[flag]?.gates ?? []).includes('live-game-check');

// as production sets it (src/utils/preview.ts): page scripts never see it
const previewCookie = () => ({ name: 'gop_preview', value: cookie, url: BASE, httpOnly: true, secure: BASE.startsWith('https:'), sameSite: 'Lax' });
// the Cloudflare skip rule's key: a host-only cookie never leaves BASE's host, where an extra header would go to every
// host the page loads from (and Lighthouse cannot scope one)
const bypassCookies = () => (BYPASS ? [{ name: 'gop_evidence', value: BYPASS, url: BASE, httpOnly: true, secure: BASE.startsWith('https:'), sameSite: 'Lax' }] : []);

// the gop_pro session: the seeded build's fixture viewer on every page; production's test customer on sessionPaths
// only, under the /preview surface every graded load uses (a cookie's Path matches whole segments)
const sessionCookies = () => {
    if (!proCookie) return [];
    const c = { name: 'gop_pro', value: proCookie, httpOnly: true, secure: BASE.startsWith('https:'), sameSite: 'Lax' };
    if (SEEDED) return [{ ...c, url: BASE }];
    return sessionPaths(sessionOpens).map((p) => ({ ...c, domain: new URL(BASE).hostname, path: `/preview${p}` }));
};


// Cloudflare answers a client it takes for a bot with its verification page, a rate limit or its block page
// (isChallenge). That load measured Cloudflare, not the flag. The challenge is not uniform (#620: 17 of 18 runs
// refused, one through), so a challenged load or Lighthouse run is retried in a fresh context before it counts; on
// production one that still counts sends the run to the local build (FALLBACK_EXIT), and on a local build (never
// expected) it leaves the check not measured.
const RETRIES = Math.max(0, Number(process.env.FLAG_EVIDENCE_CHALLENGE_RETRIES ?? 2));
const backoff = (attempt) => new Promise((r) => setTimeout(r, 5_000 * 3 ** attempt));
let fallbackReason = null; // set when production stayed challenged: no cards, exit FALLBACK_EXIT
// FLAG_EVIDENCE_DEADLINE (unix seconds): Lighthouse stops measuring then, so the cards still publish inside the job's limit
const DEADLINE = Number(process.env.FLAG_EVIDENCE_DEADLINE) * 1000 || Infinity;

// the layout shifts a phone visitor sees, summed the way the walkthrough and #579 measured them
const CLS_OBSERVER = `window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true });`;

// The site's telemetry beacon (/api/client-log, components/Scripts.astro) is kept in the page, never sent. The endpoint
// allows 60 events a minute per IP and every load of a run shares one IP, so its 429 failed E2 on 19 flags (run
// 47520204072); and the web-vitals beacons a closing page sends would otherwise land in the site's real-user telemetry.
// Replacing sendBeacon and fetch for that one URL catches the close-time beacons too, which a network route does not.
// The kept bodies are read back: a js_error in them is graded (beaconErrors), since Playwright never sees some of them.
const CLIENT_LOG_KEEPER = `(() => {
    const kept = (window.__clientLog = []);
    const pending = (window.__clientLogPending = []); // a Blob or Request body is read asynchronously: the read-back waits
    const isLog = (u) => { try { const x = new URL(String(u), location.href); return x.origin === location.origin && x.pathname === '/api/client-log'; } catch { return false; } };
    const later = (p) => pending.push(p.then((t) => kept.push(t), () => {}));
    const keep = (b) => { try { if (b instanceof Blob) later(b.text()); else if (typeof b === 'string') kept.push(b); } catch {} };
    if (navigator.sendBeacon) { const send = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = (u, d) => (isLog(u) ? (keep(d), true) : send(u, d)); }
    const get = window.fetch.bind(window);
    window.fetch = (input, init) => {
        const u = typeof input === 'string' || input instanceof URL ? input : input?.url;
        if (u && isLog(u)) {
            if (init?.body !== undefined) keep(init.body); else if (input instanceof Request) later(input.clone().text());
            return Promise.resolve(new Response(null, { status: 204 }));
        }
        return get(input, init);
    };
})();`;

async function loadPage(browser, route, device, surface, panelPath = null) {
    const ctx = await browser.newContext({
        viewport: { width: device.width, height: device.height }, colorScheme: 'light', deviceScaleFactor: 1,
    });
    const jar = [...bypassCookies(), ...(panelPath ? [] : sessionCookies()), ...(surface === 'preview' ? [previewCookie()] : [])];
    if (jar.length) await ctx.addCookies(jar);
    const page = await ctx.newPage();
    if (surface === 'preview' && deployment) page.on('response', res => {
        if (res.request().isNavigationRequest() && res.frame() === page.mainFrame()) deployment.observe(route, res);
    });
    await page.addInitScript(CLS_OBSERVER);
    await page.addInitScript(CLIENT_LOG_KEEPER);
    const errors = [];
    // with where each came from: a failed resource's message carries the resource's URL (splitThrottled)
    page.on('console', (m) => { if (m.type() === 'error') errors.push({ text: m.text().slice(0, 200), url: m.location()?.url ?? '', line: m.location()?.lineNumber }); });
    page.on('pageerror', (e) => errors.push(pageException(e)));
    const url = BASE + (surface === 'preview' ? '/preview' : '') + route;
    const result = { url, device: device.name, surface };
    try {
        if (panelPath) {
            const cdp = await ctx.newCDPSession(page);
            const { success } = await cdp.send('Network.setCookie', panelCookie(panelPath, proCookie));
            if (!success) throw new Error('Paid session unavailable');
        }
        const res = await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
        result.status = res?.status() ?? 0;
        // a 403 is Cloudflare's only when its body is Cloudflare's block page: the site's own 403s are the page's answer
        const body = result.status === 403 ? await page.content().catch(() => '') : '';
        result.blocked = isChallenge({ status: result.status, headers: res?.headers() ?? {}, body });
        await page.waitForTimeout(2_000); // islands hydrate after load
        const destination = new URL(page.url());
        result.final = destination.origin === new URL(BASE).origin ? destination.pathname : 'another origin';
        result.cls_observed = await page.evaluate(() => window.__cls ?? null);
        result.roots = {};
        for (const f of flagsOn[route]) {
            if (panelPath && !panelTier(f, route)) continue;
            const sel = (panelPath || SEEDED) && panelTier(f, route) ? panelSelector(f) : selectorOf(f, route);
            result.roots[f] = sel === null ? null : await page.evaluate((s) => {
                const root = document.querySelector(s);
                if (!root) return { present: false };
                const tables = root.tagName === 'TABLE' ? [root] : [...root.querySelectorAll('table')];
                return { present: true, tables: tables.length, rows: tables.reduce((n, t) => n + t.querySelectorAll('tbody tr').length, 0) };
            }, sel);
        }
        if (panelPath) return result; // no screenshots of paid content
        // a blocked load's screenshot is Cloudflare's page: never let it replace the published one (E5 then reads incomplete)
        if (result.blocked) return result;
        // nor the pricing page a gated route was sent to: it would be published as the flag's page (E5 then reads incomplete)
        if (unentitled(route, result.final)) { result.shot_error = 'not taken: redirected to /pricing, needs an entitlement the job does not hold'; return result; }
        if (ownerRoute(route)) {
            result.shot_error = 'not taken: owner verification required';
            return result;
        }
        const dir = join(OUT, 'shots', stem(route));
        mkdirSync(dir, { recursive: true });
        // ponytail: full-page jpeg at 1x, ~0.2 MB a shot; the weekly pr-previews prune bounds the history
        // per method: a partial local run must never replace the shots a production card of another flag points at
        result.shot = `shots/${stem(route)}/${surface}-${device.name}${LOCAL ? '-local' : ''}.jpg`;
        // A screenshot is E5's, not the page's: one Chrome cannot encode (a page taller than its encoder takes) is
        // retried cut to SHOT_MAX_PX (shot_cut: the page's full height, when the cut dropped any of it), and one that still
        // fails leaves the shot missing (E5 incomplete), never E2 failed.
        try {
            await page.screenshot({ path: join(OUT, result.shot), fullPage: true, type: 'jpeg', quality: 60 });
        } catch {
            try {
                const full = await page.evaluate(() => document.documentElement.scrollHeight);
                await page.screenshot({ path: join(OUT, result.shot), fullPage: true, clip: { x: 0, y: 0, width: device.width, height: Math.min(SHOT_MAX_PX, full) }, type: 'jpeg', quality: 60 });
                if (full > SHOT_MAX_PX) result.shot_cut = full;
            } catch (e) {
                result.shot_error = String(e?.message ?? e).split('\n')[0];
                delete result.shot;
            }
        }
    } catch (e) {
        result.error = String(e?.message ?? e).split('\n')[0];
    } finally {
        // what the page's own error beacon reported, read before close. At most 5 s: a page still locked up (a goto that
        // timed out on a busy loop) must not hang the run; ctx.close() then ends the abandoned read.
        const read = page.evaluate(async () => { await Promise.allSettled(window.__clientLogPending ?? []); return window.__clientLog ?? []; })
            .catch(() => []);
        const kept = await Promise.race([read, new Promise((r) => setTimeout(() => r([]), 5_000))]);
        const beacon = beaconErrors(kept, errors);
        errors.push(...beacon.errors);
        if (beacon.notices.length) result.notices = beacon.notices;
        Object.assign(result, splitThrottled(errors));
        await ctx.close();
    }
    return result;
}

// A challenged load, or a 5xx answer (the site's server-side Data API read failing for a moment, as on 2026-12-05 08:22Z),
// is retried in a fresh context after a backoff; one still challenged or 5xx after the retries counts as it is. Like
// getJson: no retry within 15 minutes of the deadline, and once 3 loads in a row stay 5xx, later 5xx loads get one try.
// A 200 whose page lacks a flag's root is loaded once more: a page drops a section whose server-side read failed for a
// moment (the mobile load of /mbb/game/401926127 on 2026-12-05, with the desktop load a minute later showing it).
let loads5xx = 0;
async function loadWithRetry(browser, route, device, surface, panelPath = null) {
    let result;
    let rootRetried = false;
    for (let attempt = 0; ; attempt++) {
        result = await loadPage(browser, route, device, surface, panelPath);
        // Paid panels have a prerequisite note even when this run holds the
        // right session. Retry their missing data roots only on entitled loads.
        const missing = missingRoots(result.roots).filter(f => panelTier(f, route) ? !!panelPath || SEEDED : rootExpected(f));
        if (surface === 'preview' && !rootRetried && result.status === 200 && !result.blocked && !result.error
            && !unentitled(route, result.final) && missing.length && Date.now() <= DEADLINE - 15 * 60_000) {
            rootRetried = true;
            say(`${route} @ ${device.name}: no root for ${missing.join(', ')}, loading once more`);
            const first = result;
            await new Promise((r) => setTimeout(r, 5_000));
            // the card keeps what the first load missed: a section a visitor can also lose must stay visible
            result = { ...(await loadPage(browser, route, device, surface, panelPath)), root_retry: { missing, first_errors: first.errors?.length ?? 0 } };
        }
        const server = result.status >= 500;
        if (!server) loads5xx = 0;
        const done = (!result.blocked && !server) || attempt >= RETRIES || Date.now() > DEADLINE - 15 * 60_000
            || (server && !result.blocked && loads5xx >= 3);
        if (done) {
            if (server && attempt >= RETRIES) loads5xx++;
            return { ...result, attempts: attempt + 1 };
        }
        await backoff(attempt);
    }
}

function findLighthouse() {
    const roots = [join(ASTRO, 'node_modules')];
    try { roots.push(execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* none */ }
    roots.push(...(process.env.NODE_PATH ?? '').split(delimiter).filter(Boolean));
    return roots.map((r) => join(r, 'lighthouse', 'cli', 'index.js')).find(existsSync) ?? null;
}

// Lighthouse attaches (--port) to a Chrome launched here, whose cookie jar holds the preview cookie for BASE's host
// only: an --extra-headers cookie would go to every host the page loads from, and the token is an HMAC of
// ADMIN_PASS. Lighthouse 12 resets service workers and caches between runs, never cookies.
function lighthouseRun(cli, url, port, reportPath) {
    const args = [cli, url, '--output=json', `--output-path=${reportPath}`, '--quiet', '--only-categories=performance',
        `--port=${port}`, '--max-wait-for-load=90000'];
    // never read a previous run's report: a run killed before writing would report that route's numbers
    rmSync(reportPath, { force: true });
    return new Promise((ok) => {
        // Lighthouse never needs the job's secrets: the cookies are already in Chrome's jar
        const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ADMIN_PASS|SDV_AUTH_TOKEN|GH_TOKEN|FLAG_EVIDENCE_BYPASS|PYTHON_HTTP_TOKEN|PRO_COOKIE_SECRET|JOURNEY_KEY)$/.test(k)));
        const child = spawn(process.execPath, args, { stdio: 'ignore', env });
        const timer = setTimeout(() => child.kill('SIGKILL'), 300_000);
        child.on('exit', () => {
            clearTimeout(timer);
            try {
                const rep = JSON.parse(readFileSync(reportPath, 'utf8'));
                // Lighthouse refuses a 403/429 document ("... (Status code: 403)"): Cloudflare's answer, not the page's
                if (rep.runtimeError) return ok({ error: rep.runtimeError.message, blocked: lighthouseChallenged(rep.runtimeError.message) });
                // a redirect off the preview surface would grade the public page
                const landed = new URL(rep.finalDisplayedUrl ?? rep.finalUrl ?? url);
                if (landed.origin !== new URL(BASE).origin || !onPreview(landed.pathname)) {
                    return ok({ error: `left the preview surface for ${landed.pathname}` });
                }
                ok({ cls: rep.audits['cumulative-layout-shift']?.numericValue ?? null, lcp: rep.audits['largest-contentful-paint']?.numericValue ?? null });
            } catch { ok({ error: 'no report' }); } finally { rmSync(reportPath, { force: true }); }
        });
    });
}

// called at the end, once everything writeCards reads is defined
// Append as routes finish so an interrupted run still shows where the time went.
// Keep diagnostics in the workflow artifact, separate from published verdicts.
function timing(phase, route, started, runs) {
    appendFileSync(join(OUT, 'timings.jsonl'), JSON.stringify({ phase, route, ms: Date.now() - started, runs }) + '\n');
}

async function runBrowser() {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'timings.jsonl'), '');
    if (!process.env.ADMIN_PASS) { console.error('ADMIN_PASS is needed to mint the preview cookie (or pass --no-browser)'); process.exit(2); }
    cookie = mintPreviewCookie(process.env.ADMIN_PASS);
    if (SEEDED) proCookie = mintProCookie(FIXTURE_EMAIL, process.env.PRO_COOKIE_SECRET);
    if (JOURNEY_KEY) {
        const s = await journeySignIn({ base: BASE, key: JOURNEY_KEY, jar: { ...(BYPASS ? { gop_evidence: BYPASS } : {}), gop_preview: cookie } });
        if (s.ok) { proCookie = s.proCookie; sessionOpens = s.landing === '/pro' ? 'pro' : 'plus'; say(`signed in as the test customer (opens ${sessionOpens} pages)`); }
        else console.warn(`[flag-evidence] no test-customer session, gated pages stay not measured: ${s.step}: ${s.problem}`);
    }
    const chromium = await loadChromium();
    const browser = await chromium.launch(launchOptions());
    try {
        // one load first (with its retries), so a challenged run falls back in a minute instead of after the page phase.
        // Passing it proves nothing about the rest: every later load is checked too.
        if (!LOCAL && routes.length) {
            const probe = await loadWithRetry(browser, routes[0], DEVICES[0], 'preview');
            if (probe.blocked) { fallbackReason = whyFallBack({ loads: [probe], bypass: !!BYPASS }); return; }
        }
        await pool(routes, POOL, async (route, k) => {
            if (deployment?.conflicted) return;
            const started = Date.now();
            pages[route] = { preview: {}, public: {} };
            for (const surface of ['preview', 'public']) {
                for (const d of DEVICES) pages[route][surface][d.name] = await loadWithRetry(browser, route, d, surface);
            }
            // Never replace a shared preview load with a paid one. Keep the
            // normal screenshots, Lighthouse measurements and guest checks.
            const panel = flagsOn[route].find(f => panelTier(f, route));
            const path = proCookie && panelSessionPath(BASE, panel, sessionOpens, route);
            if (path) {
                for (const d of DEVICES) {
                    const load = await loadWithRetry(browser, route, d, 'preview', path);
                    panels.set(route + ':' + d.name, panelResult(load, route));
                }
            }
            timing('page', route, started);
            say(`page ${k + 1}/${routes.length} ${route}`);
        });
    } finally { await browser.close(); }

    if (deployment?.conflicted) return;
    const previewLoads = routes.flatMap((r) => Object.values(pages[r].preview));
    // public loads too: their screenshots are E5's other half
    const allLoads = routes.flatMap((r) => [...Object.values(pages[r].preview), ...Object.values(pages[r].public)]);
    allLoads.push(...panels.values());
    if (!LOCAL && (fallbackReason = whyFallBack({ loads: allLoads, bypass: !!BYPASS }))) return;
    // a challenge page keeps its /preview URL, so a blocked load never counts as reaching the surface
    const previewOk = previewLoads.filter((l) => !l.blocked && onPreview(l.final));
    if (previewLoads.length && !previewOk.length && routes.some(r => !ownerRoute(r))) {
        console.error(LOCAL ? 'the local build refused every preview load: does ADMIN_PASS match its .dev.vars?' : 'production refused every preview load: is ADMIN_PASS the deployed one?');
        process.exit(1);
    }

    writeCards(); // E1, E2, E4-E6 survive whatever happens to the Lighthouse phase
    if (deployment?.conflicted) return;

    const cli = findLighthouse();
    const tmp = mkdtempSync(join(tmpdir(), 'flag-evidence-'));
    const lo = launchOptions();
    // the fragment is the browser's, never the server's; Lighthouse loads the page itself, once per distinct URL
    const paths = [...new Set(routes.map((r) => r.split('#')[0]))];
    const measured = {};
    let chrome = null;
    let profile = null;
    // A fresh Chrome per path: Lighthouse's storage reset unregisters the page's service worker (the 'pwa' flag's
    // /sw.js) before every run, and in a local reproduction a long-lived Chrome kept one more process per run (none
    // without the worker). One Chrome for every path lost the runner ~100 minutes in, on every run of 2026-12-13 after
    // #825. Closing Chrome ends them all.
    // Each launch gets its own profile folder, so one a late Chrome helper still holds is only left for the end.
    // A close that fails falls back to the browser's; when that fails too the error stops the phase, so no Chrome is
    // launched beside one that may still be running.
    const closeChrome = async () => {
        const c = chrome;
        chrome = null;
        if (c) await c.close().catch((e) => { const b = c.browser(); if (!b) throw e; return b.close(); });
        if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* tmp's removal retries it */ }
        profile = null;
    };
    const openChrome = async (k) => {
        profile = join(tmp, `profile-${k}`);
        // viewport null: Playwright must not emulate a size on the tabs Lighthouse opens. Port 0: Chrome picks a free
        // port and writes it to DevToolsActivePort in its profile.
        chrome = await chromium.launchPersistentContext(profile, { ...lo, viewport: null, args: [...(lo.args ?? []), '--remote-debugging-port=0'] });
        await chrome.addCookies([previewCookie(), ...bypassCookies(), ...sessionCookies()]);
        // the tabs Lighthouse opens keep the telemetry beacon in the page too (CLIENT_LOG_KEEPER): nothing graded reads it here
        if (deployment) chrome.on('response', res => {
            if (res.request().isNavigationRequest() && res.frame() === res.frame().page().mainFrame()) {
                deployment.observe(paths[k], res, 'lighthouse');
            }
        });
        await chrome.addInitScript(CLIENT_LOG_KEEPER);
        // up to 5 s for Chrome to write the file, a tiny chance per launch that ~170 launches a run would otherwise meet
        for (let wait = 0; ; wait++) {
            try { const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); if (port) return port; } catch { /* not written yet */ }
            if (wait >= 50) throw new Error('Chrome reported no debugging port');
            await new Promise((r) => setTimeout(r, 100));
        }
    };
    try {
        if (!cli) throw new Error('lighthouse not installed');
        for (const [k, path] of paths.entries()) {
            if (deployment?.conflicted) return;
            if (Date.now() > DEADLINE) { measured[path] = { error: 'not measured: the run reached its deadline', runs: 0, outOfTime: true }; continue; }
            // Lighthouse sees a status, never a body: a 403 the page phase already read as the site's own is the page's
            // answer, not Cloudflare's
            // a page that needs an entitlement the job does not hold lands on /pricing: Lighthouse would grade that page
            const ownLoads = routes.filter((r) => r.split('#')[0] === path).flatMap((r) => Object.values(pages[r].preview).map((l) => [r, l]));
            // one redirect settles it: a gated route never renders for the job, and a load that failed before landing
            // anywhere must not send Lighthouse to grade the pricing page as the route
            if (ownLoads.some(([r, l]) => unentitled(r, l.final))) {
                measured[path] = { error: 'not measured: needs an entitlement the job does not hold (redirected to /pricing)', runs: 0, entitlement: true };
                continue;
            }
            if (ownerRoute(path)) {
                measured[path] = { error: 'not measured: admin login requires owner verification', runs: 0, unmeasured: true };
                continue;
            }
            const site403 = routes.some((r) => r.split('#')[0] === path && Object.values(pages[r].preview).some((l) => l.status === 403 && !l.blocked));
            const started = Date.now();
            await closeChrome();
            let port;
            // a launch that fails costs this path, never the paths after it, and leaves it not measured, not failed
            try { port = await openChrome(k); } catch (e) {
                await closeChrome();
                measured[path] = { error: `not measured: Chrome did not start: ${String(e?.message ?? e).split('\n')[0]}`, runs: 0, unmeasured: true };
                say(`lighthouse ${k + 1}/${paths.length} ${path}: ${measured[path].error}`);
                continue;
            }
            const runs = [];
            for (let i = 0; i < RUNS; i++) {
                let run;
                for (let attempt = 0; ; attempt++) {
                    if (deployment?.conflicted) return;
                    run = await lighthouseRun(cli, `${BASE}/preview${path}`, port, join(tmp, `r${i}.json`));
                    if (site403 && run.blocked) run = { error: run.error };
                    if (!run.blocked || attempt >= RETRIES) break;
                    await backoff(attempt);
                }
                runs.push(run);
            }
            if (deployment?.conflicted) return;
            const ok = runs.filter((r) => !r.error);
            measured[path] = ok.length
                ? { cls: median(ok.map((r) => r.cls)), lcp: median(ok.map((r) => r.lcp)), runs: ok.length }
                : runs.length && runs.every((r) => r.blocked) ? { blocked: true, runs: 0 }
                : { error: runs.find((r) => !r.blocked)?.error ?? runs[0]?.error ?? 'no runs', runs: 0 };
            timing('lighthouse', path, started, measured[path].runs);
            // free memory in the log, so the next leak shows as a falling number instead of a runner that vanishes
            say(`lighthouse ${k + 1}/${paths.length} ${path}${measured[path].blocked ? ' (every run blocked by Cloudflare)' : ''} · ${(freemem() / 2 ** 30).toFixed(1)} GiB free`);
        }
    } catch (e) {
        const error = `not measured: the lighthouse phase stopped: ${String(e?.message ?? e).split('\n')[0]}`;
        say(error);
        for (const p of paths) measured[p] ??= { error, runs: 0, unmeasured: true };
    } finally {
        await closeChrome().catch(() => {});
        try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the runner's temp folder goes with the job */ }
    }
    // the page phase got through but a path's every Lighthouse run stayed challenged: the same fallback, one method per run
    if (!LOCAL && (fallbackReason = whyFallBack({ paths: measured, bypass: !!BYPASS }))) return;
    for (const r of routes) vitals[r] = measured[r.split('#')[0]];
    lighthouseDone = true;
}

/** names the other hosts that rate-limited the runner, so a pass that set errors aside says so */
// a load that found the root only when loaded again: passed, and said so, since a visitor's load can miss it the same way
function retryNote(loads) {
    const retried = loads.filter((x) => x.root_retry);
    return retried.length ? ` (${retried.length} loads showed the root only on a second load: ${retried.map((x) => `${x.route} @ ${x.device}`).join(', ')})` : '';
}

function throttledNote(loads) {
    const urls = [...new Set(loads.flatMap((x) => x.throttled ?? []))];
    if (!urls.length) return '';
    const hosts = [...new Set(urls.map((u) => { try { return new URL(u).host; } catch { return u; } }))];
    return ` (${urls.length} resources from ${hosts.join(', ')} answered the runner 429 and are not counted)`;
}

/** names the browser notices a pass did not count (beaconErrors), so the card still shows them */
function noticeNote(loads) {
    const noted = loads.filter((x) => x.notices?.length);
    if (!noted.length) return '';
    const total = new Map();
    for (const { text, count } of noted.flatMap((x) => x.notices)) total.set(text, (total.get(text) ?? 0) + count);
    return ` (${noted.length} loads reported ${[...total].map(([t, n]) => `${t} x${n}`).join('; ')}, not counted)`;
}

function e2(flag) {
    if (opt['no-browser']) return { status: undefined, reason: 'not run (--no-browser)', loads: [] };
    const sel = selectorOf(flag, null);
    const loads = entries[flag].routes.flatMap((r) => DEVICES.map((d) => {
        const tier = panelTier(flag, r);
        const paid = tier && panels.get(r + ':' + d.name);
        const l = paid || pages[r]?.preview?.[d.name] || { error: 'not loaded' };
        const root = l.roots?.[flag];
        const problems = [];
        if (tier && !paid && !SEEDED) problems.push(`needs a verified ${tier} test session`);
        if (l.blocked) return { route: r, device: d.name, http: l.status ?? 0, ok: null, problems: [`not measured: Cloudflare answered HTTP ${l.status}`], errors: [] };
        // a Pro or Plus page without the entitlement is the pricing page: nothing on it speaks for the flag
        if (!ownerRoute(r) && !l.error && !l.errors?.length && l.status === 200 && unentitled(r, l.final)) {
            return { route: r, device: d.name, http: l.status ?? 0, ok: null, problems: [`not measured: needs an entitlement the job does not hold (redirected to ${l.final})`], errors: [] };
        }
        if (ownerLoginRedirect(r, l)) {
            return { route: r, device: d.name, http: l.status, ok: null,
                problems: ['not measured: preview redirects to admin login by design; owner verification required'], errors: [] };
        }
        if (l.error) problems.push(`navigation failed: ${l.error}`);
        else {
            if (l.status !== 200) problems.push(`HTTP ${l.status}`);
            if (ownerRoute(r)) problems.push('expected the owner login redirect to /admin/login');
            else if (!onPreview(l.final)) problems.push(`left the preview surface for ${l.final}`);
            if (flag === 'nba-team-cap-sheet' && l.status === 404) {
                problems.push('verify NBA_CAP_DATA_TOKEN access, the current release and the requested team');
            }
            if (l.errors?.length) problems.push(`${l.errors.length} console errors: ${l.errors[0]}`);
            if (sel !== null && !root?.present) problems.push(`no ${(paid || SEEDED) && tier ? panelSelector(flag) : selectorOf(flag, r)}`);
            if (tier && root?.present && !root.tables) problems.push('panel rendered without its data table');
            if (root?.tables && !root.rows) problems.push('a table with no rows');
        }
        // kept on the load, not counted: another host's 429 (the runner's, splitThrottled), ResizeObserver's loop notice
        // (beaconErrors) and a shot Chrome could not take (E5's)
        return { route: r, device: d.name, http: l.status ?? 0, ok: !problems.length, problems, errors: l.errors ?? [],
            ...(l.throttled?.length ? { throttled: l.throttled } : {}), ...(l.notices?.length ? { notices: l.notices } : {}),
            ...(l.shot_error ? { shot_error: l.shot_error } : {}),
            ...(l.root_retry?.missing.includes(flag) ? { root_retry: l.root_retry } : {}) };
    }));
    if (flag === 'bball-latest-strip' && !liveRoute && !loads.some(l => l.ok === false)) {
        return { status: undefined, reason: 'not measured: no live NBA game on the schedule, only the final control was checked', loads };
    }
    const bad = loads.filter((x) => x.ok === false);
    const blocked = loads.filter((x) => x.ok === null);
    const describe = (xs) => xs.map((x) => `${x.route} @ ${x.device}: ${x.problems.join(', ')}`).join('; ');
    // a local build's KV and R2 hold only the fixtures: a page reading any other source fails only on a broken request,
    // else it is not measured
    const stores = LOCAL ? localStores(entries[flag], SEEDED ? SEEDED_SOURCES : []) : [];
    if (stores.length && !entries[flag].routes.some(ownerRoute)) return { ...gradeLocalStoreLoads(loads, stores), loads };
    // a pass that read the fixtures says so, so it never reads as a pass on real store data
    const onFixtures = SEEDED && (entries[flag].sources ?? []).some((x) => SEEDED_SOURCES.includes(x)) ? ' (against synthetic store fixtures)' : '';
    return {
        // a real problem fails the flag; a challenged load (on production it falls back first) leaves it incomplete
        status: bad.length ? 'fail' : blocked.length ? undefined : 'pass',
        reason: bad.length ? describe(bad) : blocked.length ? `${blocked.length} of ${loads.length} loads not measured: ${describe(blocked)}`
            : `${loads.length} loads clean${onFixtures}${sel === null ? ' (no root to find: selector null)' : ''}${retryNote(loads)}${throttledNote(loads)}${noticeNote(loads)}`,
        loads,
    };
}

function e3(flag) {
    if (opt['no-browser']) return { status: undefined, reason: 'not run (--no-browser)', routes: [] };
    const rs = entries[flag].routes.map((r) => {
        if (!lighthouseDone) return { route: r, cls: null, lcp_ms: null, runs: 0, status: undefined, error: 'not measured yet' };
        const v = vitals[r] ?? { error: 'not measured' };
        if (v.blocked) return { route: r, cls: null, lcp_ms: null, runs: 0, status: undefined, error: 'not measured: Cloudflare blocked every run' };
        // the job's own trouble (its deadline, an entitlement it lacks, a Chrome that did not start), never the page's
        if (v.outOfTime || v.entitlement || v.unmeasured) return { route: r, cls: null, lcp_ms: null, runs: 0, status: undefined, error: v.error };
        return { route: r, cls: v.cls ?? null, lcp_ms: v.lcp ?? null, runs: v.runs ?? 0, cls_observed: pages[r]?.preview?.mobile?.cls_observed ?? null,
            status: v.error ? 'fail' : gradeVitals(v.cls, v.lcp, { local: LOCAL }), ...(v.error ? { error: v.error } : {}) };
    });
    if (!lighthouseDone) return { status: undefined, reason: 'not measured: the run stopped before the Lighthouse phase finished', routes: rs };
    const bad = rs.filter((r) => r.status !== 'pass');
    const graded = rs.filter((r) => r.status !== undefined).map((r) => r.status);
    return {
        // a blocked route alone leaves E3 incomplete; with a real failure beside it, E3 fails
        status: graded.includes('fail') ? 'fail' : graded.length === rs.length ? worst(graded) : undefined,
        reason: (bad.length ? bad.map((r) => `${r.route}: ${r.error ?? `CLS ${r.cls?.toFixed(3)}${LOCAL ? '' : `, LCP ${Math.round(r.lcp_ms)} ms`}`}`).join('; ')
            : `phone CLS${LOCAL ? '' : ' and LCP'} within the lines on ${rs.length} routes`) + (LOCAL ? ' (local build: LCP recorded, not graded)' : ''),
        routes: rs,
    };
}

function e5(flag) {
    const shots = entries[flag].routes.flatMap((r) => ['preview', 'public'].flatMap((s) => DEVICES.map((d) => {
        const l = pages[r]?.[s]?.[d.name];
        // a shot cut to its first SHOT_MAX_PX says so (cut: the page's full height), and a missing one says why (error)
        return { route: r, surface: s, device: d.name, path: l?.shot && existsSync(join(OUT, l.shot)) ? l.shot : null,
            ...(l?.shot_cut ? { cut: l.shot_cut } : {}), ...(l?.shot_error ? { error: l.shot_error } : {}) };
    })));
    return { status: 'n/a', complete: !opt['no-browser'] && shots.every((s) => s.path), shots };
}

// ---------------------------------------------------------------- E4: tests; E6: PRs
const TEST = join(ASTRO, 'test');
const testFiles = readdirSync(TEST, { recursive: true }).filter((f) => /\.test\.ts$/.test(f) && !/flagEvidence/.test(f))
    .map((f) => ({ path: `astro/test/${f.replaceAll('\\', '/')}`, text: readFileSync(join(TEST, f), 'utf8') }));
// the latest push run on main with a verdict (a fork's "main" PR runs too): a cancelled or skipped run says nothing about the tests
const mainRun = (await getJson(`https://api.github.com/repos/${REPO}/actions/workflows/test.yml/runs?branch=main&event=push&status=completed&per_page=30`, gh))
    .body?.workflow_runs?.find((r) => r.conclusion === 'success' || r.conclusion === 'failure');
const mainTests = mainRun ? { conclusion: mainRun.conclusion, sha: mainRun.head_sha, url: mainRun.html_url } : null;

function e4(flag) {
    const { covering, naming } = testCoverage(flag, testFiles);
    const base = { covering, naming, main: mainTests };
    if (!mainTests) return { status: 'warn', reason: 'could not read the latest test run on main', ...base };
    if (mainTests.conclusion !== 'success') return { status: 'fail', reason: `main's latest test run: ${mainTests.conclusion}`, ...base };
    if (covering.length) return { status: 'pass', reason: `${covering.length} tests turn it on`, ...base };
    return { status: 'warn', reason: naming.length ? 'named in tests, never turned on' : 'no test names it', ...base };
}

const shallow = execFileSync('git', ['-C', ASTRO, 'rev-parse', '--is-shallow-repository'], { encoding: 'utf8' }).trim() === 'true';
// One immutable history for both the pre-Lighthouse checkpoint and the final cards.
const history = await flagHistory(ASTRO, flags);
function e6(flag) {
    const e = entries[flag];
    const prs = [...new Set([...history.get(flag), ...e.prs, ...(e.evidence ?? [])])].sort((a, b) => a - b);
    return { status: 'n/a', prs, ...(shallow ? { note: 'shallow clone: history search incomplete' } : {}) };
}

// ---------------------------------------------------------------- the cards
// the code that was checked out (on a deploy-triggered run GITHUB_SHA is main's tip, not the deployed commit)
const commit = execFileSync('git', ['-C', ASTRO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const generated_at = now.toISOString();
// on a local build: what was measured, and why production was not (the workflow passes the production run's reason)
const methodNote = LOCAL ? {
    method_note: `a production build of ${commit.slice(0, 7)} served on the runner at ${BASE}, reading the live Data API and a processor on the runner built as python/Dockerfile builds it; `
        + (SEEDED ? 'KV and R2 were seeded with synthetic fixtures only (3 CFB predictions, a Pro entitlement for a test viewer and a one-game pro/odds/odds.json); '
            + `a page whose manifest sources are all among ${SEEDED_SOURCES.join('; ')} is graded, and E2 is not measured on one that reads any other KV or R2 source`
            : 'KV and R2 are empty (E2 not measured on pages that read them)') + '; CLS is graded, LCP is not',
    fallback_reason: process.env.FLAG_EVIDENCE_FALLBACK_REASON?.trim() || null,
} : {};
// Preserve a conflict even when an earlier checkpoint already wrote cards.
const deployment = LOCAL || opt['no-browser'] ? null : deploymentTracker(commit, BASE, conflict => {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(join(OUT, 'superseded.json'), JSON.stringify(conflict));
    say('Production deployment changed or could not be verified. Retaining the previously published evidence.');
}, process.env.FLAG_EVIDENCE_DEPLOY_ID);
let index;
const cards = new Map();
function writeCards() {
// the top level describes this run only: a partial run's publish merges its flags into an index other runs wrote,
// so each flags[] entry carries its own method, note and reason
index = { generated_at, base: BASE, commit, previewFlags, method: METHOD, ...methodNote, flags: {} };
for (const flag of flags) {
    const checks = { E1: e1(flag), E2: e2(flag), E3: e3(flag), E4: e4(flag), E6: e6(flag), E10: { status: 'pass', generated_at } };
    const E5 = e5(flag);
    checks.E5 = E5;
    const gates = Object.fromEntries((entries[flag].gates ?? []).map((g) => [g, 'open']));
    const served = deployment ? { servedVersions: deployment.forRoutes(entries[flag].routes) } : {};
    const card = {
        ...served, flag, generated_at, base: BASE, commit, method: METHOD, ...methodNote, summary: flagSummary(FEATURES_SRC, flag), manifest: entries[flag], checks,
        automated_state: automatedState(checks, E5.complete),
        // the admin Flags tab recomputes this with the gates' and notes' real state (verdictDigest)
        verdict_digest: verdictDigest(checks, checks.E6.prs, null, gates, METHOD),
    };
    cards.set(flag, card);
    mkdirSync(join(OUT, flag), { recursive: true });
    writeFileSync(join(OUT, flag, 'evidence.json'), JSON.stringify(card, null, 1) + '\n');
    // per flag, so a partial run's merged index never makes an untouched flag look fresh
    // method, note and reason per flag: a partial run merges these entries into an index other runs wrote
    const manifestDigest = digest(flag);
    index.flags[flag] = { ...served, generated_at, commit, manifestDigest, method: METHOD, ...methodNote, summary: card.summary, routes: entries[flag].routes, automated_state: card.automated_state, statuses: Object.fromEntries(Object.entries(checks).map(([k, v]) => [k, v.status ?? null])), verdict_digest: card.verdict_digest };
}
writeFileSync(join(OUT, 'index.json'), JSON.stringify(index, null, 1) + '\n');
const queue = reviewQueue(cards.values(), flagGroups);
writeFileSync(join(OUT, 'review.json'), JSON.stringify({ generated_at, commit, method: METHOD, ...queue }, null, 1));
return queue;
}
if (opt['no-browser']) lighthouseDone = true; // E3 then says 'not run (--no-browser)'
else await runBrowser();
if (existsSync(join(OUT, 'superseded.json'))) {
    // Never clear a production conflict or replace prior cards via a local rerun.
    process.exit(0);
}
if (fallbackReason) {
    // no cards from a challenged run: the workflow serves a local build and runs this script again
    console.error(process.env.GITHUB_ACTIONS ? `::warning::${fallbackReason}: falling back to a local build` : `${fallbackReason}. Run again against a local build: --base http://127.0.0.1:4321`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `fallback_reason=${fallbackReason.replace(/[\r\n]+/g, ' ')}\n`);
    rmSync(OUT, { recursive: true, force: true });
    process.exit(FALLBACK_EXIT);
}
const queue = writeCards();
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, reviewSummary(index, queue));
const counts = Object.values(index.flags).reduce((c, f) => ({ ...c, [f.automated_state]: (c[f.automated_state] ?? 0) + 1 }), {});
say(`wrote ${flags.length} cards to ${relative(process.cwd(), OUT) || '.'}: ${JSON.stringify(counts)}`);
if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = Object.entries(index.flags).map(([f, c]) => `| \`${f}\` | ${c.automated_state} | ${['E1', 'E2', 'E3', 'E4'].map((k) => c.statuses[k] ?? '-').join(' | ')} |`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [`### Flag evidence (${generated_at}, ${METHOD})`, '',
        ...(LOCAL ? [`Measured on a local build: ${methodNote.fallback_reason ?? 'run against a localhost base'}.`, ''] : []), `${JSON.stringify(counts)}`, '',
        '| flag | state | E1 data | E2 live | E3 vitals | E4 tests |', '|---|---|---|---|---|---|', ...rows, ''].join('\n'));
}
