// The post-deploy smoke check (.github/workflows/deploy.yml, after the Worker is live): fetch about ten real routes
// and fail loudly on a wrong status, a missing known string or a slow answer. Routes, grading and the per-route run
// (tries, and the ESPN question a failing game page gets): lib/smoke-checks.mjs.
//
//   BASE=https://gameonpaper.com SMOKE_BYPASS=... node scripts/smoke-check.mjs
//
// Cloudflare challenges datacenter clients. SMOKE_BYPASS (the workflow's CF_EVIDENCE_BYPASS secret) is sent as the
// cookie gop_evidence, which the zone's skip rule matches on gameonpaper.com (the flag-evidence job's rule, no new
// one). Without it the check still runs, and a challenge fails it by name.
// Exit 1 when a route fails. A game page skipped because ESPN is down is a warning, not a failure.
import { appendFileSync } from 'node:fs';
import { checkRoute, espnDown, SMOKE_MAX_MS, smokeSummary, SMOKE_ROUTES } from './lib/smoke-checks.mjs';

const BASE = (process.env.BASE ?? 'https://gameonpaper.com').replace(/\/+$/, '');
const BYPASS = (process.env.SMOKE_BYPASS ?? '').trim();
const ATTEMPTS = Math.max(1, Number(process.env.SMOKE_ATTEMPTS ?? 3));
const PAUSE_MS = Number(process.env.SMOKE_PAUSE_MS ?? 10_000);

async function site(route) {
    const t0 = Date.now();
    // redirect manual: a redirect is the route's answer (and the cookie never follows one to another host)
    const res = await fetch(BASE + route.path, {
        redirect: 'manual',
        headers: { 'user-agent': 'gop-smoke-check', ...(BYPASS ? { cookie: `gop_evidence=${BYPASS}` } : {}) },
        // an answer slower than the route's limit fails anyway; do not wait long past it
        signal: AbortSignal.timeout((route.maxMs ?? SMOKE_MAX_MS) + 5_000),
    });
    const body = await res.text();
    return { status: res.status, ms: Date.now() - t0, body, headers: Object.fromEntries(res.headers) };
}

const deps = { site, espnDown, wait: (ms) => new Promise((done) => setTimeout(done, ms)), attempts: ATTEMPTS, pauseMs: PAUSE_MS };
// all at once: the run is as long as its slowest route (a hung site ends inside the step's timeout), and ten
// requests are nothing to the site
const results = await Promise.all(SMOKE_ROUTES.map((route) => checkRoute(route, deps)));
for (const r of results) {
    const verdict = r.problem ? 'FAIL' : r.skipped ? 'SKIP' : 'ok  ';
    console.log(`${verdict} ${r.path} -> ${r.status ?? 'no answer'} in ${r.ms ?? '?'} ms (attempt ${r.attempts}${r.cache ? `, cache ${r.cache}` : ''})${r.title ? ` "${r.title}"` : ''}${r.problem ? `: ${r.problem}` : r.skipped ? `: ${r.skipped}` : ''}`);
    if (r.problem) console.log(`::error title=Smoke check failed::${r.path}: ${r.problem}`);
    if (r.skipped) console.log(`::warning title=Smoke check skipped::${r.path}: ${r.skipped}`);
    if (r.oldTitle && !r.problem) console.log(`::warning title=Old title still cached::${r.path}: purge-game-cache with tags=league-flip refreshes it`);
}

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, smokeSummary(BASE, results));
const failed = results.filter((r) => r.problem);
if (failed.length) {
    console.error(`${failed.length} of ${results.length} routes failed the smoke check of ${BASE}`);
    process.exit(1);
}
const skipped = results.filter((r) => r.skipped).length;
console.log(`all ${results.length - skipped} checked routes passed the smoke check of ${BASE}${skipped ? ` (${skipped} skipped: ESPN unavailable)` : ''}`);
