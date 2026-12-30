import { execFileSync } from 'node:child_process';
import { evidenceTime } from './evidence-verdict.mjs';

const repo = 'repos/saiemgilani/game-on-paper-app';
const readTimeout = 120_000;
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: readTimeout, windowsHide: true }).trim();
// All API calls here are reads. A failed --paginate may have emitted many valid
// pages before a gateway error. Start from page one and use only a complete read.
// Retry the GitHub CLI's HTTP status, never a substring of JSON or a git failure.
// Preserve the synchronous CLI contract while backing off between reads.
function pause(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function githubRead(args, exec = run, wait = pause) {
    for (let attempt = 0; ; attempt++) {
        try {
            return exec('gh', 'api', ...args);
        } catch (error) {
            if (attempt >= 2 || error?.status !== 1 || !/^gh: .+\(HTTP 50[234]\)\s*$/m.test(String(error.stderr))) throw error;
            const delay = 1_000 * (2 ** attempt);
            console.warn(`GitHub read failed at the gateway. Restarting the request in ${delay}ms.`);
            wait(delay);
        }
    }
}

// The advisory settle job must leave time to return control to the coordinator.
// Reserve an entire CLI timeout before *each* read, including retries and job lookups.
export function githubReadUntil(deadline, now = () => performance.now(), exec = run) {
    return args => githubRead(args, (...command) => {
        if (now() + readTimeout >= deadline) throw new Error('Rollout lookup budget exhausted');
        return exec(...command);
    });
}

const api = (path, ...args) => githubRead([repo + path, ...args]);
const blob = () => api('/contents/flag-evidence/index.json?ref=pr-previews', '--jq', '.sha');

function hasDuplicateRuns(runs) {
    return new Set(runs.map(run => run.id)).size !== runs.length;
}

// Deploys are serialized, but GitHub can update the metadata of any old run.
// Only the deploy-web job tells us when a Worker rollout finished. Treat the
// run's updated_at as an upper bound on job completion, never as its rank.
export function resolveDeployments(runs, jobsFor, count = 1) {
    const ranked = [];
    // Drift between page requests can repeat a queued or older run. Check
    // the whole listing before filtering or stopping at a completion bound.
    if (hasDuplicateRuns(runs)) {
        throw new Error('Deployment history changed while paging. Retry.');
    }
    if (runs.some(run => run.status !== 'completed' && run.run_attempt > 1)) {
        throw new Error('A deployment rerun is pending. Retry after the attempt finishes.');
    }
    const finished = runs.filter(run => run.status === 'completed');
    for (const run of finished) {
        if (!Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.run_attempt) ||
            !/^[a-f0-9]{40}$/.test(run.head_sha) || !Number.isFinite(evidenceTime(run.updated_at))) {
            throw new Error('Invalid deployment history');
        }
    }
    finished.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    for (const run of finished) {
        if (ranked.length >= count && Date.parse(run.updated_at) < ranked[count - 1].completed) break;
        const jobs = jobsFor(run);
        const web = jobs.filter(job => job.name === 'deploy-web');
        if (web.length > 1) throw new Error('Ambiguous deploy-web attempts for ' + run.id);
        // A cancelled queue entry or failed API job may never have touched the Worker.
        if (!web.length || web[0].conclusion === 'skipped') {
            // The preceding attempt of this run may still be serving.
            if (run.run_attempt === 1 && run.conclusion !== 'success') continue;
            throw new Error('Missing successful deploy-web for ' + run.id);
        }
        const [job] = web;
        const completed = evidenceTime(job.completed_at);
        if (job.run_id !== run.id || job.run_attempt !== run.run_attempt ||
            job.head_sha !== run.head_sha || !Number.isFinite(completed) || completed > Date.parse(run.updated_at)) {
            throw new Error('Unverified deploy-web attempt for ' + run.id);
        }
        const smokeSkipped = jobs.some(j =>
            (j.name === 'smoke-api' && j.conclusion !== 'success') ||
            j.steps?.some(step =>
                (['Smoke check the site', 'Smoke check the API'].includes(step.name) && step.conclusion !== 'success') ||
                (['Incomplete Web smoke coverage', 'Incomplete API smoke coverage'].includes(step.name) && step.conclusion !== 'skipped')));
        ranked.push({
            build: run.head_sha + '-' + run.id, attempt: run.run_attempt, completed,
            success: run.conclusion === 'success' && job.conclusion === 'success' && !smokeSkipped,
        });
        ranked.sort((a, b) => b.completed - a.completed);
    }
    if (!ranked.length) throw new Error('Cannot identify a successful main deployment');
    if (!ranked[0].success) throw new Error('Latest rollout failed or skipped smoke checks. Verify production before measuring ' + ranked[0].build);
    if (ranked.some((r, i) => i > 0 && i <= count && r.completed === ranked[i - 1].completed)) {
        throw new Error('Ambiguous Worker rollout order. Verify production before measuring.');
    }
    return ranked.slice(0, count);
}

export function deployments(count = 1, read = githubRead) {
    const query = (path, ...args) => read([repo + path, ...args]);
    // No API filters. Filtered lists can omit older reruns beyond the first 1,000 results.
    function history() {
        const lines = query('/actions/workflows/deploy.yml/runs?per_page=100', '--paginate', '--jq',
            '.workflow_runs[] | select(.head_branch=="main") | {status,conclusion,updated_at,id,head_sha,run_attempt} | @json');
        return lines.split('\n').filter(Boolean).map(line => JSON.parse(line));
    }
    let runs = history();
    // A push during pagination can move an entry onto the next page. Discard
    // the entire read once. The resolver still rejects a second unstable list.
    if (hasDuplicateRuns(runs)) {
        console.warn('Deployment history changed while paging. Restarting once from page one.');
        runs = history();
    }
    return resolveDeployments(runs, run => {
        const page = JSON.parse(query('/actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100'));
        if (!Array.isArray(page.jobs) || page.total_count !== page.jobs.length) {
            throw new Error('Incomplete jobs for deployment ' + run.id);
        }
        return page.jobs;
    }, count);
}

export function latestDeployment() {
    return deployments()[0];
}

// Deploy smoke checks can fail after the Worker is already serving a new build.
// A successful Actions run alone is never sufficient to certify a publication.
export function requireServedBuild(build, observed) {
    if (!observed) throw new Error('Supply the current app_version from /admin/api/version or the fresh site footer after --live');
    if (observed !== build) throw new Error('Serving build differs from the latest successful deploy. Do not use these grades.');
}

export function publishedIndex(sha = blob()) {
    if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error('No published index');
    return JSON.parse(api('/git/blobs/' + sha, '-H', 'Accept: application/vnd.github.raw+json'));
}

export function livePublication(root) {
    const { build, attempt, completed } = latestDeployment();
    const git = (...args) => run('git', '-C', root, ...args);
    const check = () => {
        if (git('rev-parse', 'HEAD') !== build.split('-')[0] || git('status', '--porcelain', '--', 'src', 'scripts', 'test/stubs')) {
            throw new Error('Use a clean web checkout of deployed build ' + build);
        }
    };
    check();
    const sha = blob();
    const index = publishedIndex(sha);
    return { build, index, attempt, completed, sha, verify() {
        check();
        const latest = latestDeployment();
        if (sha !== blob() || build !== latest.build || attempt !== latest.attempt || completed !== latest.completed) throw new Error('Publication or deployment changed. Retry.');
    } };
}
