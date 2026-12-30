import { entitlementRedirect, gradeVitals, measuredVitals, ownerRoute, panelTier } from './flag-evidence-checks.mjs';
import { sessionHolds } from './journey.mjs';

export const SHARDS = 4;
export const BASE = 'https://gameonpaper.com';
export const RUNS = 3;

// Give the four workers a little longer than an hour to finish the tail.
// Within the 75-minute job always reserve a final five-minute subprocess
// and two minutes to close the browser and upload, even after a slow setup.
export function shardDeadline(started, jobStart = started) {
    const job = Number(jobStart);
    if (!Number.isSafeInteger(job) || job <= 0 || job > started) throw new Error('Invalid shard start time');
    return Math.min(started + 64 * 60_000, job + 68 * 60_000);
}

// Deduplicate fragments, preserve query strings. If one flag on a path
// requires special handling, keep that whole path on the session runner.
export function shardPlan(entries) {
    const paths = new Map();
    for (const [flag, manifest] of Object.entries(entries)) {
        for (const route of manifest.routes) {
            const path = route.split('#')[0];
            const eligible = !ownerRoute(path) && !/^\/admin(?:[/?]|$)/.test(path) && !sessionHolds('pro', path) &&
                !entitlementRedirect(path, '/pricing') && !panelTier(flag, route) &&
                !manifest.gates?.includes('live-game-check');
            paths.set(path, eligible && paths.get(path) !== false);
        }
    }
    const shards = Array.from({ length: SHARDS }, () => []);
    const eligible = [...paths.keys()].filter(p => paths.get(p)).sort();
    eligible.forEach((path, i) => shards[i % SHARDS].push(path));
    return shards;
}

/** @param {string} commit
 * @param {Record<string, string | undefined>} [env] */
export function identity(commit, env = process.env) {
    const { FLAG_EVIDENCE_DEPLOY_ID: deploy, FLAG_EVIDENCE_DEPLOY_ATTEMPT: attempt,
        GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: retry } = env;
    if (!/^[a-f0-9]{40}$/.test(commit) ||
        ![deploy, attempt, run, retry].every(id => /^[1-9]\d*$/.test(id ?? ''))) throw new Error('Missing rollout identity');
    return { build: commit + '-' + deploy, attempt, run, retry, base: BASE, runs: RUNS };
}


// Only carry bounded counts from the shard, never raw reports, cookies or error strings.
function failures(value, allowLocal = false) {
    const count = value.breaches;
    const { clsBreaches, lcpBreaches } = value;
    const split = clsBreaches !== undefined || lcpBreaches !== undefined;
    if (count === undefined && !split) return {};
    if (!Number.isInteger(count) || count < 0 || count > RUNS) throw new Error('Invalid Lighthouse failure count');
    // A trial can fail both metrics, but the union must agree with the total.
    if (!split) {
        // With three paired visits a failing median needs at least two
        // breaches. If both medians pass or warn, at most one visit per
        // metric failed. Their union can still contain two different visits.
        const failed = gradeVitals(value.cls, value.lcp) === 'fail';
        if (failed ? count < 2 : count === RUNS) throw new Error('Lighthouse median contradicts failure count');
        return { breaches: count };
    }
    // Local summaries grade CLS alone. Production shards must still supply both counts.
    if (allowLocal && lcpBreaches === null && clsBreaches === count) {
        return { breaches: count, clsBreaches, lcpBreaches };
    }
    if (![clsBreaches, lcpBreaches].every(n => Number.isInteger(n) && n >= 0 && n <= count)
        || clsBreaches + lcpBreaches < count) throw new Error('Invalid Lighthouse metric counts');
    // With three runs, a failing median means a majority failed that
    // metric. The combined count alone cannot tell us which one failed.
    const majority = n => n > RUNS / 2;
    if (majority(clsBreaches) !== (gradeVitals(value.cls, null, { local: true }) === 'fail')
        || majority(lcpBreaches) !== (gradeVitals(0, value.lcp) === 'fail')) {
        throw new Error('Lighthouse median contradicts metric counts');
    }
    return { breaches: count, clsBreaches, lcpBreaches };
}

export function sample(path, value, ms) {
    if (value?.runs !== RUNS || !measuredVitals(value)) return { path, retry: true };
    return { path, cls: value.cls, lcp: value.lcp, runs: RUNS, ms, ...failures(value, true) };
}

// Check every route against the complete plan and both run attempts before using any measurements.
export function combineShards(plan, expected, parts, now) {
    if (parts.length !== SHARDS || plan.length !== SHARDS) throw new Error('Incomplete Lighthouse matrix');
    const measured = new Map();
    let started = now;
    let conflict = null;
    for (const [index, paths] of plan.entries()) {
        const part = parts[index];
        if (part?.index !== index || Object.keys(expected).some(key => part[key] !== expected[key]) ||
            !Number.isSafeInteger(part.started) || part.started <= 0 || part.started > now) {
            throw new Error('Lighthouse shard identity mismatch at ' + index);
        }
        started = Math.min(started, part.started);
        if (part.conflict) {
            if (!paths.includes(part.conflict.path) ||
                !['unexpected-build', 'left-preview', 'unverified-version', 'no-preview-response'].includes(part.conflict.reason)) {
                throw new Error('Unknown Lighthouse conflict');
            }
            conflict = { reason: part.conflict.reason, route: part.conflict.path, phase: 'lighthouse' };
            continue;
        }
        if (!Array.isArray(part.samples) || part.samples.length !== paths.length) throw new Error('Incomplete Lighthouse shard');
        for (const [i, path] of paths.entries()) {
            const row = part.samples[i];
            if (row?.path !== path) throw new Error('Unexpected Lighthouse route in shard ' + index);
            // The producer emits exactly { path, retry: true } for an
            // unmeasured route. Never replace a contradictory result by rerunning it.
            if (Object.hasOwn(row, 'retry')) {
                if (row.retry !== true || Object.keys(row).length !== 2) throw new Error('Invalid Lighthouse retry');
                continue;
            }
            if (row.error || row.blocked || row.runs !== RUNS || !measuredVitals(row) || !Number.isSafeInteger(row.ms) || row.ms < 0) {
                throw new Error('Invalid Lighthouse sample');
            }
            measured.set(path, { cls: row.cls, lcp: row.lcp, runs: RUNS, ms: row.ms, ...failures(row) });
        }
    }
    return { measured, started, conflict };
}

// Summarize the collected measurements only. A retry belongs to the
// coordinator and is never counted as a pass or a performance failure.
export function shardSummary(plan, expected, reports, now) {
    const { measured, conflict } = combineShards(plan, expected, reports, now);
    if (conflict) throw new Error('Deployment changed during Lighthouse measurements');
    const planned = plan.flat().length;
    const grades = { pass: 0, warn: 0, fail: 0 };
    for (const { cls, lcp } of measured.values()) grades[gradeVitals(cls, lcp)]++;
    // Report aggregate workload only. A trailing gap is consistent with a
    // deadline, but the matrix by itself cannot identify why a trial stopped.
    const workers = reports.map(({ index, samples }) => {
        let measured = 0, measuredMs = 0, maxMs = 0, trailingRetries = 0;
        for (const row of samples) {
            if (row.retry) {
                trailingRetries++;
                continue;
            }
            measured++;
            measuredMs += row.ms;
            maxMs = Math.max(maxMs, row.ms);
            trailingRetries = 0;
        }
        const planned = samples.length;
        return { index, planned, measured, measuredMs, maxMs, earlierRetries: planned - measured - trailingRetries, trailingRetries };
    });
    return { planned, measured: measured.size, serialRetries: planned - measured.size, grades, workers };
}

// Run the original serial check for every explicit retry and any route with
// a site-specific 403. Callers already filtered owner and entitlement redirects.
export async function coordinatePaths(paths, matrix, site403, serial, record) {
    const measured = {};
    const pending = [];
    for (const path of paths) {
        const sample = matrix?.measured.get(path);
        if (sample && !site403.has(path)) {
            const { ms, ...value } = sample;
            measured[path] = value;
            record({ phase: 'lighthouse', route: path, ms, runs: value.runs });
        } else pending.push(path);
    }
    const extra = await serial(pending);
    const requested = new Set(pending);
    if (Object.keys(extra).some(path => !requested.has(path))) throw new Error('Unexpected serial route');
    return Object.assign(measured, extra);
}
