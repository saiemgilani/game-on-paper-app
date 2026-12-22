import { execFileSync } from 'node:child_process';

const repo = 'repos/saiemgilani/game-on-paper-app';
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 120_000, windowsHide: true }).trim();
const api = (path, ...args) => run('gh', 'api', repo + path, ...args);
const blob = () => api('/contents/flag-evidence/index.json?ref=pr-previews', '--jq', '.sha');

export function latestBuild(lines) {
    // An older workflow may have been rerun. Creation order is not completion order.
    const [latest] = lines.split('\n').filter(Boolean).map(line => JSON.parse(line))
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || b.id - a.id);
    if (!latest || !Number.isSafeInteger(latest.id) || !/^[a-f0-9]{40}$/.test(latest.head_sha)
        || !Number.isFinite(Date.parse(latest.updated_at))) throw new Error('Cannot identify a successful main deployment');
    return latest.head_sha + '-' + latest.id;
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

export function latestDeployment() {
    return latestBuild(api('/actions/workflows/deploy.yml/runs?per_page=100', '--paginate', '--jq',
        '.workflow_runs[] | select(.head_branch=="main" and .conclusion=="success") | {updated_at,id,head_sha} | @json'));
}

export function livePublication(root) {
    const build = latestDeployment();
    const git = (...args) => run('git', '-C', root, ...args);
    const check = () => {
        if (git('rev-parse', 'HEAD') !== build.split('-')[0] || git('status', '--porcelain', '--', 'src', 'scripts', 'test/stubs')) {
            throw new Error('Use a clean web checkout of deployed build ' + build);
        }
    };
    check();
    const sha = blob();
    const index = publishedIndex(sha);
    return { build, index, verify() {
        check();
        if (sha !== blob() || build !== latestDeployment()) throw new Error('Publication or deployment changed. Retry.');
    } };
}
