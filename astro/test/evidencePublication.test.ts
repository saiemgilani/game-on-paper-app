import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { workflowBash, workflowEnv } from './helpers/workflowBash';
import { describe, expect, test, vi } from 'vitest';
import { deploymentTracker, publicationAudit, publicationProblems } from '../scripts/lib/evidence-deployment.mjs';
import { githubRead } from '../scripts/lib/live-publication.mjs';
import { manifestDigest } from '../scripts/lib/evidence-registry.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

const commit = '19e8bb7b74c069e338c79eb089d0155fd5886d12';
const build = commit + '-51064130640';
const base = 'https://gameonpaper.com';
const name = 'team-epa-timeline';
const manifest = FLAG_EVIDENCE[name];
const routes = manifest.routes;
const expected = { [name]: { manifestDigest: manifestDigest(manifest), routes } };
const method = 'production-preview';
const servedVersions = Object.fromEntries(routes.map(route => [route, [build]]));
// Verdict projection from the team-epa-timeline card on ae7faf914, December 27.
const statuses = { E1: 'pass', E2: 'pass', E3: 'pass', E4: 'pass', E6: 'n/a', E10: 'pass', E5: 'n/a' };
const card = { ...expected[name], commit, method, servedVersions, statuses, automated_state: 'passing',
    verdict_digest: '6266af4a1de94449bc8be5d3e52d88dfb13b48d07668769b8bdfaa0516fe7715' };
const index = { commit, method, flags: { [name]: card } };

describe('GitHub deployment reads', () => {
    const args = ['repos/saiemgilani/game-on-paper-app/actions/workflows/deploy.yml/runs?per_page=100', '--paginate'];
    const error = (http: number) => Object.assign(new Error('gh api failed'), {
        status: 1, stdout: 'partial history', stderr: `gh: We could not respond in time. (HTTP ${http})\n`,
    });

    test('discards an interrupted history and restarts at page one with bounded backoff', () => {
        const read = vi.fn().mockImplementationOnce(() => { throw error(504); })
            .mockImplementationOnce(() => { throw error(503); }).mockReturnValue('complete history');
        const wait = vi.fn();
        expect(githubRead(args, read, wait)).toBe('complete history');
        expect(read.mock.calls).toEqual(Array(3).fill(['gh', 'api', ...args]));
        expect(wait.mock.calls).toEqual([[1000], [2000]]);
    });
    test('exhausted retries fail closed', () => {
        const failure = error(502);
        const read = vi.fn(() => { throw failure; });
        expect(() => githubRead(args, read, vi.fn())).toThrow(failure);
        expect(read).toHaveBeenCalledTimes(3);
    });
    test.each([error(401), error(403), error(404), error(429), Object.assign(error(504), { status: null }),
        Object.assign(error(403), { stdout: '(HTTP 504)' })])('never retries other failures', failure => {
        const read = vi.fn(() => { throw failure; });
        expect(() => githubRead(args, read, vi.fn())).toThrow(failure);
        expect(read).toHaveBeenCalledTimes(1);
    });
});

// The workflow archives scripts alone when validating a rolled-back revision.
test('the publication verifier loads without application source files', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'gop-publication-'));
    try {
        cpSync(new URL('../scripts/lib/', import.meta.url), join(cwd, 'lib'), { recursive: true });
        const run = spawnSync(process.execPath, ['--input-type=module', '-e', "import './lib/evidence-deployment.mjs'"], { cwd, encoding: 'utf8' });
        expect(run.status, run.stderr).toBe(0);
    } finally {
        rmSync(cwd, { recursive: true, force: true });
    }
});

describe('published production evidence', () => {
    test('a passing verdict cannot postdate its own publication', () => {
        const recorded = { ...card, generated_at: '2026-12-29T18:52:33.728Z' };
        const problems = (generated_at: string) => publicationProblems({
            ...index, generated_at, flags: { [name]: recorded },
        }, build, expected);
        expect(problems(recorded.generated_at)).toEqual([]);
        expect(problems('2026-12-29T18:52:33.727Z')).toEqual([name]);
    });

    test('distinguishes failing cards measured for this attempt from retained failures', () => {
        const completed = Date.parse('2026-12-27T10:00:00Z');
        const failure = { ...card, automated_state: 'failing', statuses: { ...statuses, E1: 'fail' },
            generated_at: new Date(completed + 1000).toISOString() };
        const audit = (patch: object, published = failure.generated_at) => publicationAudit({
            ...index, generated_at: published, flags: { [name]: { ...failure, ...patch } },
        },
            build, expected, completed, completed + 2000);
        expect(audit({}).failures).toEqual({ measured: [name], unverified: [] });
        expect(audit({ ...card, generated_at: new Date(completed - 1).toISOString() }).groups.invalidVerdict).toEqual([name]);
        expect(audit({ ...card, generated_at: failure.generated_at }, new Date(completed + 2001).toISOString()).groups.invalidVerdict).toEqual([name]);
        for (const stamp of ['', new Date(completed).toISOString(), new Date(completed + 3000).toISOString()]) {
            expect(audit({}, stamp).failures).toEqual({ measured: [], unverified: [name] });
        }
        for (const change of [{ generated_at: undefined }, { generated_at: new Date(completed + 3000).toISOString() },
            { generated_at: new Date(completed - 1).toISOString() },
            { method: 'local-build' }, { manifestDigest: '' }, { servedVersions: {} }]) {
            expect(audit(change).failures).toEqual({ measured: [], unverified: [name] });
        }
    });

    test('groups overlapping repairs by local flag and redacts unexpected remote names', () => {
        const changed = { ...card, manifestDigest: '', commit: 'old', routes: [...routes, null] };
        const flags = { [name]: changed, 'unexpected/private': card };
        const audit = publicationAudit({ ...index, flags }, build, expected);
        expect(audit.groups).toMatchObject({ changedManifest: [name], otherCommit: [name], routes: [name], servedBuild: [name] });
        expect(audit.problems).toEqual([name, 'unexpected cards: 1']);
        expect(JSON.stringify(audit)).not.toContain('private');
        const redeploy = publicationAudit(index, commit + '-1', expected);
        expect(redeploy.groups.servedBuild).toEqual([name]);
        expect(redeploy.groups.otherCommit).toEqual([]);
    });

    test('a matching build alone cannot certify missing or contradictory grades', () => {
        const audit = (changes: object) => publicationAudit({ ...index, flags: { [name]: { ...card, ...changes } } }, build, expected);
        for (const changes of [
            { verdict_digest: '' }, { statuses: {} }, { statuses: { ...statuses, E3: null } },
            { statuses: { ...statuses, E2: 'fail' } }, { statuses: { ...statuses, E2: 'unknown' } },
            { automated_state: 'failing' }, { statuses: { ...statuses, E10: null } },
        ]) expect(audit(changes).groups.invalidVerdict).toEqual([name]);
        // Missing browser measurements are legitimate incomplete evidence.
        expect(audit({ automated_state: 'incomplete', statuses: { ...statuses, E3: null } }).problems).toEqual([]);
        const stale = audit({ servedVersions: { ...servedVersions, '/private': [commit + '-1'] } });
        expect(stale.groups.servedBuild).toEqual([name]);
        expect(JSON.stringify(stale)).not.toContain('private');
    });

    test('matches every route, including an extra live route when verified', () => {
        expect(publicationProblems(index, build, expected)).toEqual([]);
        const live = '/nba/game/401910160';
        const extra = { ...card, routes: [live, ...routes], servedVersions: { ...servedVersions, [live]: [build] } };
        expect(publicationProblems({ ...index, flags: { [name]: extra } }, build, expected)).toEqual([name]);
        const strip = 'bball-latest-strip';
        const stripExpected = { [strip]: expected[name] };
        const appended = { ...extra, routes: [...routes, live] };
        expect(publicationProblems({ ...index, flags: { [strip]: appended } }, build, stripExpected)).toEqual([strip]);
        expect(publicationProblems({ ...index, flags: { [strip]: extra } }, build, stripExpected)).toEqual([]);
        for (const route of ['/unrelated', '//example.invalid/other', '/nba/game/short', routes[0]]) {
            const wrong = { ...card, routes: [route, ...routes], servedVersions: { ...servedVersions, [route]: [build] } };
            expect(publicationProblems({ ...index, flags: { [strip]: wrong } }, build, stripExpected)).toEqual([strip]);
        }
    });
    test('rejects stale, partial, mixed and local measurements even on the same revision', () => {
        for (const flags of [
            {}, { ...index.flags, retired: card }, { [name]: { ...card, routes: routes.slice(1) } },
            { [name]: { ...card, manifestDigest: 'old' } }, { [name]: { ...card, method: 'local-build' } },
            { [name]: { ...card, commit: 'other' } }, { [name]: { ...card, servedVersions: {} } },
            { [name]: { ...card, servedVersions: { ...servedVersions, [routes[0]]: [build, commit + '-1'] } } },
        ]) expect(publicationProblems({ ...index, flags }, build, expected).length).toBeGreaterThan(0);
        expect(publicationProblems(index, commit + '-1', expected)).toContain(name);
        expect(publicationProblems({ ...index, method: 'local-build' }, build, expected)).toContain('index');
    });
    test('Lighthouse reset between two preview requests is not a site navigation', () => {
        // Replay the first route in run 51065951961 with the Chrome navigation
        // sequence observed using Lighthouse 12 on a persistent profile.
        const route = '/nba/game/401909088';
        const conflict = vi.fn();
        const tracker = deploymentTracker(commit, base, conflict);
        const visit = (url: string) => tracker.observe(route, {
            status: () => 200, request: () => ({ isNavigationRequest: () => true }), url: () => url,
            headers: () => url === base + '/preview' + route ? { 'x-gop-preview-version': build } : {},
        }, 'lighthouse');
        visit(base + '/preview' + route);
        visit('chrome://terms/');
        visit(base + '/preview' + route);
        expect(tracker.forRoutes([route])).toEqual({ [route]: [build] });
        expect(tracker.conflicted).toBe(false);
        visit(base + route);
        expect(tracker.conflicted).toBe(true);
        expect(conflict).toHaveBeenCalledWith(expect.objectContaining({ phase: 'lighthouse', reason: 'left-preview' }));
        const empty = deploymentTracker(commit, base, vi.fn());
        empty.observe(route, { status: () => 200, request: () => ({ isNavigationRequest: () => true }),
            url: () => 'chrome://terms/' }, 'lighthouse');
        empty.forRoutes([route]);
        expect(empty.conflicted).toBe(true);
    });

    test('a same-SHA redeploy stops the browser phase at the first conflicting navigation', () => {
        const conflict = vi.fn();
        const tracker = deploymentTracker(commit, base, conflict, '51064130640');
        const response = (version: string) => ({
            status: () => 200, request: () => ({ isNavigationRequest: () => true }),
            url: () => base + '/preview' + routes[0], headers: () => ({ 'x-gop-preview-version': version }),
        });
        tracker.observe(routes[0], response(build));
        expect(tracker.conflicted).toBe(false);
        const stale = deploymentTracker(commit, base, conflict, '51064130640');
        stale.observe(routes[0], response(commit + '-1'));
        expect(stale.conflicted).toBe(true);
        expect(conflict).toHaveBeenCalledOnce();
    });
});

test('a deployment-triggered local fallback checks the attempt before every push', () => {
    const yaml = readFileSync(new URL('../../.github/workflows/flag-evidence.yml', import.meta.url), 'utf8').replaceAll('\r', '');
    const loop = yaml.split('for attempt in 1 2 3 4 5; do')[1];
    const guard = loop.slice(0, loop.indexOf('            g push')).replace(/^            /gm, '');
    const run = (expected: string) => spawnSync(workflowBash, ['-e', '-c', [
        'jq() { echo local-build; }',
        'latest_deploy() { echo "$LATEST"; }',
        guard.replace('>> "$GITHUB_OUTPUT"', ''),
        'echo ready',
    ].join('\n')], { encoding: 'utf8', env: {
        ...workflowEnv(), LATEST: build + ' 2 1798058400000', EXPECTED_DEPLOY: expected, GITHUB_STEP_SUMMARY: '/dev/null',
    } });
    expect(run('').stdout).toContain('ready');
    expect(run(build + ' 2').stdout).toContain('ready');
    const stale = run(build + ' 1');
    expect(stale.status).toBe(0);
    expect(stale.stdout).toContain('result=superseded before publication');
    expect(stale.stdout).not.toContain('ready');
});

test('a second deploy during the push fails the post-publication check', () => {
    const yaml = readFileSync(new URL('../../.github/workflows/flag-evidence.yml', import.meta.url), 'utf8').replaceAll('\r', '');
    const check = yaml.split('# A deploy can finish during the push.')[1].split('\n').slice(1).join('\n')
        .split('verify >>')[0].replace(/^          /gm, '');
    const run = (after: string) => spawnSync(workflowBash, ['-e', '-c', [
        'jq() { echo production-preview; }',
        'latest_deploy() { echo "$AFTER"; }',
        check,
    ].join('\n')], { encoding: 'utf8', env: { ...workflowEnv(), latest: build, AFTER: after, GITHUB_STEP_SUMMARY: '/dev/null' } });
    expect(run(build).status).toBe(0);
    const superseded = run(commit + '-51064130641');
    expect(superseded.status).toBe(1);
    expect(superseded.stdout).toContain('published cards are stale');
});
