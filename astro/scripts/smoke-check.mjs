// The post-deploy smoke check (.github/workflows/deploy.yml, after the Worker is live): fetch about ten real routes
// and fail loudly on a wrong status, a missing known string or a slow answer. Routes and grading: lib/smoke-checks.mjs.
//
//   BASE=https://gameonpaper.com SMOKE_BYPASS=... node scripts/smoke-check.mjs
//
// Cloudflare challenges datacenter clients. SMOKE_BYPASS (the workflow's CF_EVIDENCE_BYPASS secret) is sent as the
// cookie gop_evidence, which the zone's skip rule matches on gameonpaper.com (the flag-evidence job's rule, no new
// one). Without it the check still runs, and a challenge fails it by name.
// A route passes when any of its attempts passes: the first request after a deploy can land on a cold isolate or
// before the new version reaches every colo. Exit 1 when a route never passes.
import { appendFileSync } from 'node:fs';
import { gradeResponse, SMOKE_MAX_MS, smokeSummary, SMOKE_ROUTES } from './lib/smoke-checks.mjs';

const BASE = (process.env.BASE ?? 'https://gameonpaper.com').replace(/\/+$/, '');
const BYPASS = (process.env.SMOKE_BYPASS ?? '').trim();
const ATTEMPTS = Math.max(1, Number(process.env.SMOKE_ATTEMPTS ?? 3));
const PAUSE_MS = Number(process.env.SMOKE_PAUSE_MS ?? 10_000);

async function fetchRoute(route) {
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

async function checkRoute(route) {
    const r = { path: route.path, attempts: 0 };
    for (let i = 0; i < ATTEMPTS; i++) {
        if (i) await new Promise((done) => setTimeout(done, PAUSE_MS));
        r.attempts++;
        try {
            const got = await fetchRoute(route);
            Object.assign(r, { status: got.status, ms: got.ms, problem: gradeResponse(route, got), title: /<title>([^<]{0,120})/.exec(got.body)?.[1], cache: got.headers['cf-cache-status'] });
        } catch (e) {
            Object.assign(r, { status: null, ms: null, title: undefined, cache: undefined, problem: `no answer: ${e?.name ?? 'error'} ${String(e?.message ?? e).slice(0, 120)}` });
        }
        if (!r.problem) break;
    }
    return r;
}

// all at once: the run is as long as its slowest route (a hung site ends inside the step's timeout), and ten
// requests are nothing to the site
const results = await Promise.all(SMOKE_ROUTES.map(checkRoute));
for (const r of results) {
    console.log(`${r.problem ? 'FAIL' : 'ok  '} ${r.path} -> ${r.status ?? 'no answer'} in ${r.ms ?? '?'} ms (attempt ${r.attempts}${r.cache ? `, cache ${r.cache}` : ''})${r.title ? ` "${r.title}"` : ''}${r.problem ? `: ${r.problem}` : ''}`);
    if (r.problem) console.log(`::error title=Smoke check failed::${r.path}: ${r.problem}`);
}

if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, smokeSummary(BASE, results));
const failed = results.filter((r) => r.problem);
if (failed.length) {
    console.error(`${failed.length} of ${results.length} routes failed the smoke check of ${BASE}`);
    process.exit(1);
}
console.log(`all ${results.length} routes passed the smoke check of ${BASE}`);
