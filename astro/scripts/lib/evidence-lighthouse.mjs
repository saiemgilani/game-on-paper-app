import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchOptions } from './browser.mjs';
import { gradeVitals, measuredVitals, lighthouseChallenged, median, onPreview } from './flag-evidence-checks.mjs';

const ASTRO = fileURLToPath(new URL('../..', import.meta.url));
const say = m => console.log('[flag-evidence] ' + m);

// The site's telemetry beacon (/api/client-log, components/Scripts.astro) is kept in the page, never sent. The endpoint
// allows 60 events a minute per IP and every load of a run shares one IP, so its 429 failed E2 on 19 flags (run
// 47520204072); and the web-vitals beacons a closing page sends would otherwise land in the site's real-user telemetry.
// Replacing sendBeacon and fetch for that one URL catches the close-time beacons too, which a network route does not.
// The kept bodies are read back: a js_error in them is graded (beaconErrors), since Playwright never sees some of them.
export const CLIENT_LOG_KEEPER = `(() => {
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

function findLighthouse() {
    const roots = [join(ASTRO, 'node_modules')];
    try { roots.push(execSync('npm root -g', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* none */ }
    roots.push(...(process.env.NODE_PATH ?? '').split(delimiter).filter(Boolean));
    return roots.map((r) => join(r, 'lighthouse', 'cli', 'index.js')).find(existsSync) ?? null;
}

// Keep observed and simulated timings distinct. End times are relative to navigation,
// not durations or an assertion that every font or stylesheet blocked paint.
export function observedTimings(audits) {
    const items = audits['network-requests']?.details?.items;
    const requests = Array.isArray(items) ? items : [];
    const lastEnd = type => requests.reduce((end, r) => {
        if (r?.resourceType !== type || !r.finished || !/^https?:/.test(r.url) || !Number.isFinite(r.networkEndTime)) return end;
        return Math.max(end ?? 0, r.networkEndTime);
    }, null);
    return {
        server: audits['server-response-time']?.numericValue,
        cssEnd: lastEnd('Stylesheet'),
        fontEnd: lastEnd('Font'),
        paint: audits.metrics?.details?.items?.[0]?.observedLargestContentfulPaint,
    };
}

// Only emit numeric summaries. Raw reports can contain private URLs, content and selectors.
export function timingSummary(runs) {
    return ['server', 'cssEnd', 'fontEnd', 'paint', 'lcp', 'cls'].map(key => {
        const value = median(runs.map(run => run[key]));
        if (value === null) return key + '=n/a';
        return key + '=' + (key === 'cls' ? value.toFixed(4) : Math.round(value) + 'ms');
    }).join(' ');
}

// Whitelist a few numeric diagnostics and HTML tags. A Lighthouse report from a
// signed-in preview contains private URLs, DOM snippets and names. Never copy
// arbitrary report fields or include the full report in the evidence artifact.
const metric = n => Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
const list = items => Array.isArray(items) ? items : [];

export function paintSample(audits) {
    const observed = audits.metrics?.details?.items?.[0];
    const breakdown = list(audits['lcp-breakdown-insight']?.details?.items);
    const node = breakdown.find(r => r?.type === 'node');
    const tag = typeof node?.path === 'string' ? node.path.split(',').at(-1) : null;
    const phases = list(breakdown.find(r => r?.type === 'table')?.items);
    const requests = list(audits['network-requests']?.details?.items).filter(r =>
        r?.finished === true && typeof r.url === 'string' && /^https?:/.test(r.url));
    const totals = type => {
        const group = requests.filter(r => r.resourceType === type);
        const sizes = group.map(r => metric(r.transferSize));
        return {
            count: group.length,
            bytes: sizes.includes(null) ? null : sizes.reduce((a, b) => a + b, 0),
            high: group.filter(r => ['High', 'VeryHigh'].includes(r.priority)).length,
            cached: group.filter(r => ['disk', 'memory', 'prefetch'].includes(r.cache)).length,
        };
    };
    const chain = list(audits['network-dependency-tree-insight']?.details?.items)
        .find(r => r?.value?.type === 'network-tree');
    const tasks = list(audits['long-tasks']?.details?.items).map(t => metric(t?.duration)).filter(Number.isFinite);
    return {
        element: ['P', 'H1', 'H2', 'H3', 'IMG', 'VIDEO', 'DIV', 'SPAN', 'TD', 'TH'].includes(tag) ? tag : 'other',
        firstContentfulPaintMs: metric(observed?.observedFirstContentfulPaint),
        domContentLoadedMs: metric(observed?.observedDomContentLoaded),
        loadMs: metric(observed?.observedLoad),
        renderDelayMs: metric(phases.find(r => r?.subpart === 'elementRenderDelay')?.duration),
        longestChainMs: metric(chain?.value?.longestChain?.duration),
        blockingSavingsMs: metric(audits['render-blocking-insight']?.metricSavings?.LCP),
        blockingTimeMs: metric(audits['total-blocking-time']?.numericValue),
        longestTaskMs: tasks.length ? tasks.reduce((max, ms) => Math.max(max, ms)) : null,
        resources: Array.isArray(audits['network-requests']?.details?.items) ? {
            html: totals('Document'), css: totals('Stylesheet'), fonts: totals('Font'),
            scripts: totals('Script'), images: totals('Image'),
        } : null,
    };
}

// Lighthouse attaches (--port) to a Chrome launched here, whose cookie jar holds the preview cookie for BASE's host
// only: an --extra-headers cookie would go to every host the page loads from, and the token is an HMAC of
// ADMIN_PASS. Lighthouse 12 resets service workers and caches between runs, never cookies.
function lighthouseRun(BASE, cli, url, port, reportPath) {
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
                ok({
                    cls: rep.audits['cumulative-layout-shift']?.numericValue ?? null,
                    lcp: rep.audits['largest-contentful-paint']?.numericValue ?? null,
                    ...observedTimings(rep.audits),
                    sample: paintSample(rep.audits),
                });
            } catch { ok({ error: 'no report' }); } finally { rmSync(reportPath, { force: true }); }
        });
    });
}

// A missing CLS on one run and missing LCP on another must never produce
// a complete median. Local builds only grade CLS, as in E3.
export function summarizeVitals(runs, local = false) {
    if (runs.length && runs.every(r => r.blocked)) return { blocked: true, runs: 0 };
    const valid = runs.filter(r => !r.error && !r.blocked && measuredVitals(r, local));
    if (!valid.length || valid.length !== runs.length) {
        const error = runs.find(r => !r.blocked && r.error)?.error;
        if (!error && valid.length && runs.every(r => r.blocked || valid.includes(r))) {
            return { error: 'not measured: partial Cloudflare challenge', unmeasured: true, runs: valid.length };
        }
        return { error: error ?? 'incomplete Lighthouse sample', runs: valid.length };
    }
    const breaches = valid.filter(r => gradeVitals(r.cls, r.lcp, { local }) === 'fail').length;
    return {
        cls: median(valid.map(r => r.cls)), lcp: median(valid.map(r => r.lcp)), runs: valid.length,
        breaches,
        clsBreaches: valid.filter(r => gradeVitals(r.cls, null, { local: true }) === 'fail').length,
        lcpBreaches: local ? null : valid.filter(r => gradeVitals(0, r.lcp) === 'fail').length,
    };
}

// Shards can only contribute a complete set. Once a trial is unavailable
// after retries, leave the whole page to the serial runner. A slow or
// shifting page is still a measurement, so always keep those trials.
export async function runTrials(measure, {
    count, retries, backoff, shard = false, deadline = Infinity, now = Date.now,
    deployment = null, siteBlocked = false,
}) {
    const runs = [];
    for (let i = 0; i < count; i++) {
        let run;
        for (let attempt = 0; ; attempt++) {
            if (deployment?.conflicted) return runs;
            if (shard && now() >= deadline) return [...runs, { error: 'shard deadline' }];
            run = await measure(i);
            if (siteBlocked && run.blocked) run = { error: run.error };
            if (!run.blocked || attempt >= retries) break;
            if (deployment?.conflicted || (shard && now() >= deadline)) break;
            await backoff(attempt);
        }
        runs.push(run);
        if (shard && (run.error || run.blocked || !measuredVitals(run))) break;
    }
    return runs;
}

// Always use one fresh browser per path, one at a time on a runner.
// Session setup and entitlement decisions stay outside the measurement engine.
export async function measurePaths(paths, {
    chromium, cookies, deployment, base: BASE, runs: RUNS, timing,
    retries: RETRIES, backoff, deadline: DEADLINE, site403 = new Set(), local = false, shard = false,
}) {
    if (!paths.length) return {};
    const cli = findLighthouse();
    const tmp = mkdtempSync(join(tmpdir(), 'flag-evidence-'));
    const lo = launchOptions();
    // the fragment is the browser's, never the server's; Lighthouse loads the page itself, once per distinct URL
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
        await chrome.addCookies(typeof cookies === 'function' ? cookies(paths[k]) : cookies);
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
            if (deployment?.conflicted) return measured;
            if (Date.now() > DEADLINE) { measured[path] = { error: 'not measured: the run reached its deadline', runs: 0, outOfTime: true }; continue; }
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
            const runs = await runTrials(
                i => lighthouseRun(BASE, cli, `${BASE}/preview${path}`, port, join(tmp, `r${i}.json`)),
                { count: RUNS, retries: RETRIES, backoff, shard, deadline: DEADLINE, deployment, siteBlocked: site403.has(path) },
            );
            if (deployment?.conflicted) return measured;
            const ok = runs.filter((r) => !r.error);
            measured[path] = summarizeVitals(runs, local);
            timing('lighthouse', path, started, measured[path].runs);
            // Log passing controls too, so paired paths can be compared in the same run.
            runs.forEach((run, i) => {
                if (run.sample) say(`sample ${path} #${i + 1} ${timingSummary([run])} ${JSON.stringify(run.sample)}`);
            });
            if (measured[path].breaches != null) say(`medians ${path} (observed server/cssEnd/fontEnd/paint, Lighthouse lcp/cls) ${timingSummary(ok)}`);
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
    return measured;
}
