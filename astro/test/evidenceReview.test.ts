import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { workflowBash, workflowEnv } from './helpers/workflowBash';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { followUps, liveGame, reviewBatches, reviewQueue, reviewSummary, routeOrder, verificationNeeds } from '../scripts/lib/evidence-review.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

test('new manifest routes lead shared routes and no page is dropped or repeated', () => {
    const entries = Object.fromEntries(['nfl-disagreed-results', 'bball-props', 'bball-lines'].map(f => [f, FLAG_EVIDENCE[f]]));
    const changed = entries['nfl-disagreed-results'].routes;
    const routes = routeOrder(entries, ['nfl-disagreed-results']);
    expect(routes.slice(0, changed.length)).toEqual(changed);
    expect(routes[changed.length]).toBe('/nba/game/401909088');
    expect(routes.sort()).toEqual([...new Set(Object.values(entries).flatMap(e => e.routes))].sort());
});

test('only a live schedule ID can add a same-site NBA game path', () => {
    const event = (id: string, state: string) => ({ id, status: { type: { state } } });
    expect(liveGame({ events: [event('401910159', 'post'), event('//other', 'in')] })).toBeNull();
    expect(liveGame({ events: [event('401910159', 'pre'), event('401910160', 'in')] })).toBe('/nba/game/401910160');
    expect(liveGame({ events: [event('012345678', 'in'), event('000000000', 'in')] })).toBeNull();
    expect(liveGame(null)).toBeNull();
});

test('a partial shared-route sample cannot erase another card’s measured failures', () => {
    const route = '/nba/game/401909088';
    const other = '/nba/game/401909089';
    const cards = ['bball-lines', 'bball-props'].map((flag, i) => ({
        flag, manifest: { ...FLAG_EVIDENCE[flag], routes: [route, other] }, automated_state: 'incomplete',
        checks: { E1: { status: 'pass' }, E4: { status: 'pass' },
            E2: { loads: [{ route, ok: true }, { route: other, ok: false }] },
            E3: { routes: i ? [{ route, status: 'fail', lcp_ms: 4968, cls: 0, failed_runs: 2 }] : [] } },
    }));
    for (const order of [cards, [...cards].reverse()]) {
        const queue = reviewQueue(order, {});
        expect(queue.routes.find(r => r.route === route)).toMatchObject({
            failures: ['bball-props'], unmeasured: ['bball-lines'], failed_runs: 2, lcp_ms: 4968,
        });
        const partial = queue.routes.find(r => r.route === other);
        expect(partial?.failures).toHaveLength(2);
        expect(partial?.unmeasured).toHaveLength(2);
    }
});

test('shared routes appear once with every affected flag and missing measurements', () => {
    const route = '/nba/game/401909088';
    const flags = ['bball-lines', 'bball-props'];
    const cards = flags.map(flag => ({ flag, manifest: { ...FLAG_EVIDENCE[flag], routes: [route] }, automated_state: 'incomplete',
        checks: { E1: { status: 'pass' }, E4: { status: 'pass' }, E2: { loads: [{ route, ok: null }] },
            E3: { routes: [{ route, status: 'fail', lcp_ms: 4968, cls: 0, failed_runs: 2 }] } } }));
    const commit = 'be2051c81eb30909aa73a478210cc46d4532f7fc';
    const build = commit + '-51684439790';
    const index = { commit, method: 'production-preview', flags: Object.fromEntries(
        flags.map(flag => [flag, { servedVersions: { [route]: [build] } }])) };
    const observed = () => reviewQueue(cards, {}, index).routes[0];
    expect(observed()).toMatchObject({ servedBuild: build, failed_runs: 2, failed_cls: null });
    index.flags[flags[1]].servedVersions[route] = [commit + '-1'];
    expect(observed().servedBuild).toBeNull();
    index.flags[flags[1]].servedVersions[route] = [];
    expect(observed().servedBuild).toBeNull();
    const queue = reviewQueue(cards, { basketball: { 'bball-lines': 'preview', 'bball-props': 'preview' } });
    expect(queue.routes).toEqual([{ route, flags, failures: flags, unmeasured: flags, lcp_ms: 4968, cls: 0, failed_runs: 2 }]);
    expect(queue.flags.every(f => f.owner === 'basketball')).toBe(true);
    const generated_at = '2026-12-22T10:13:40Z';
    const summary = reviewSummary({ generated_at, commit: '6bb84172b', method: 'production-preview' }, queue, Date.parse(generated_at) + 60_000);
    expect(summary).toContain('1 min ago');
    expect(summary).toContain('1 affected, 0 without trial counts');
    expect(summary).toContain(route + '` (2 failed mobile trials)');
    expect(summary).toContain('Failing routes: 1, 1 partially or fully unmeasured');
});

// Observed on 36666d61e. A final NBA game cannot substitute for a live one.
// Keep combined requirements together and never echo upstream text.
test('incomplete flags have a single follow-up each, including uncategorized checks', () => {
    const checks = { E1: { status: 'pass' }, E4: { status: 'pass' }, E3: { routes: [] } };
    const cards = [
        { flag: 'bball-latest-strip', checks: { ...checks, E2: { reason: 'no live NBA game', loads: [] } } },
        { flag: 'admin-access', checks: { ...checks, E2: { loads: [{ ok: null,
            problems: ['not measured: preview redirects to admin login by design; private detail'] }] },
            E5: { complete: false, shots: [{ error: 'private visual review' }] } } },
        { flag: 'admin-accounts', checks: { ...checks, E2: { loads: [] } } },
    ].map(row => ({ ...row, automated_state: 'incomplete', manifest: FLAG_EVIDENCE[row.flag] ?? { leagues: ['nba'], routes: ['/nba/game/401909088'], reads: [] } }));
    const summary = reviewSummary({ generated_at: '2026-12-27T05:36:17Z', commit: '36666d61e', method: 'production-preview' },
        reviewQueue(cards, {}));
    expect(summary).toContain('Incomplete (1) — live game — bball-latest-strip');
    expect(summary).toContain('Incomplete (1) — owner login + private visual review — admin-access');
    expect(summary).toContain('Incomplete (1) — inspect missing checks — admin-accounts');
    expect(summary).not.toContain('private detail');
    expect(summary.split('\n').filter(line => line.startsWith('- Verify '))).toEqual([]);
    expect(summary.split('\n').filter(line => line.startsWith('- Incomplete ') && line.includes('admin-access')))
        .toEqual(['- Incomplete (1) — owner login + private visual review — admin-access']);
});

// Dec 26 production cards at 5affed0c2. Both cap features use the same failing page.
test('zero-trial failures keep their preview status without claiming a measured regression', () => {
    const route = '/nba/team/1610612751/cap';
    const cards = ['nba-team-cap-sheet', 'nba-cap-value'].map(flag => ({
        flag, manifest: { ...FLAG_EVIDENCE[flag], routes: [route] }, automated_state: 'failing',
        checks: { E1: { status: 'pass' }, E4: { status: 'pass' },
            E2: { loads: ['mobile', 'desktop'].map(device => ({ route, device, http: 404, ok: false })) },
            E3: { routes: [{ route, runs: 0, failed_runs: null, status: 'fail' }] } },
    }));
    const queue = reviewQueue(cards, {});
    const flags = cards.map(c => c.flag);
    expect(queue.routes).toMatchObject([{ route, failures: flags, unmeasured: flags, noTrialFailures: flags, httpErrors: [404] }]);
    const summary = reviewSummary({ generated_at: '2026-12-26T19:45:07.010Z', commit: '5affed0c2', method: 'production-preview' }, queue);
    expect(summary).toContain('preview HTTP 404, nba-team-cap-sheet, nba-cap-value');
    expect(summary).toContain('Check page access and data before measuring vitals.');
    expect(summary).toContain('0 affected, 1 without trial counts');
    const measured = { ...cards[1], checks: { ...cards[1].checks, E2: { loads: [{ route, ok: true }] },
        E3: { routes: [{ route, status: 'warn', runs: 3, failed_runs: 1, lcp_ms: 2195 }] } } };
    for (const pair of [[cards[0], measured], [measured, cards[0]]]) {
        const mixed = reviewQueue(pair, {});
        const report = reviewSummary({ generated_at: '2026-12-26T19:45:07.010Z', commit: '5affed0c2', method: 'production-preview' }, mixed);
        expect(report).toContain('preview HTTP 404, nba-team-cap-sheet). Other flags have measurements.');
        expect(report).not.toContain('Check page access and data before measuring vitals.');
        expect(mixed.routes[0]).toMatchObject({
            lcp_ms: 2195, failed_runs: 1, failures: [flags[0]], noTrialFailures: [flags[0]],
        });
    }
});

test('season gaps, rejected story columns and missing tables have distinct safe release steps', () => {
    const reads = [
        { read: 'nfl/usage_players?season=2026', missingGames: 3, partialGames: 0, unexpectedGames: 0, parity: 'pass', reason: 'untrusted' },
        { read: 'cfb/game_story_summary?season=2010&game_id=302450005', http: 400 },
        { read: 'cfb/game_locations', http: 404 },
        { read: 'nba/player_season_ranks', http: 404 },
    ].map(r => ({ ...r, status: 'fail' }));
    const queue = reviewQueue([{ flag: 'usage-leaderboard', manifest: FLAG_EVIDENCE['usage-leaderboard'],
        checks: { E1: { reads, status: 'fail' }, E2: { loads: [] }, E3: { routes: [] }, E4: { status: 'pass' } } }], {});
    const steps = queue.sources.map(s => s.followUp);
    expect(steps).toEqual([expect.stringContaining('3 missing, 0 one-sided, 0 unexpected. Player totals agree only for credited games.'), expect.stringContaining('pbp_partial'),
        expect.stringContaining('travel seasons'), expect.stringContaining('basketball table release')]);
    expect(steps.join(' ')).not.toContain('untrusted');
    const current = queue.sources[0];
    const previous = { ...current, read: 'nfl/usage_players?season=2025', missingGames: 0 };
    const grouped = followUps({ flags: [], sources: [current, previous] });
    expect(grouped.sources).toMatchObject([
        { read: 'nfl/usage_players', checkedSeason: 2026, missingGames: 3 },
        { read: 'nfl/usage_players', checkedSeason: 2025, missingGames: 0 },
    ]);
});

test('one lagging producer has one follow-up across dependent preview flags', () => {
    // The Dec 22 Data API sweep reported the same WBB RAPM release on three routes (the flags here stand in for that day's).
    const rapm = { read: 'wbb/ncaa_rapm', newest_season: 2026, ingested_at: '2026-10-12T03:54:43.996102+00:00', status: 'warn' };
    const flags = ['bball-situational', 'bball-war-boards', 'bball-college-impact-scatter'];
    const rows = flags.map(flag => ({ flag, manifest: FLAG_EVIDENCE[flag], automated_state: 'incomplete',
        checks: { E1: { status: 'warn', reads: [rapm] }, E4: { status: 'pass' }, E2: { loads: [] }, E3: { routes: [] } } }));
    const queue = reviewQueue(rows, {});
    expect(queue.sources).toEqual([{ ...rapm, flags, followUp: expect.stringContaining('RAPM release') }]);
    expect(queue.flags.map(row => row.data)).toEqual(['warn', 'warn', 'warn']);
    const failed = { ...rapm, status: 'fail', ingested_at: '2026-12-22T13:00:00Z\n[link](https://example.invalid)' };
    const broken = { ...rows[1], checks: { ...rows[1].checks, E1: { status: 'fail', reads: [failed] } } };
    const index = { commit: '19e8bb7b7', method: 'production-preview', generated_at: '2026-12-22T13:15:39Z' };
    expect(reviewSummary(index, queue)).toContain('2026-10-12T03:54:43.996Z');
    for (const ingested_at of ['2026-02-29T03:00:00Z', '2026-01-01T24:00:00Z']) {
        expect(reviewSummary(index, { ...queue, sources: [{ ...queue.sources[0], ingested_at }] })).toContain('ingested unknown');
    }
    for (const cards of [[rows[0], broken], [broken, rows[0]]]) {
        const grouped = reviewQueue(cards, {});
        expect(grouped.sources).toEqual([{ ...failed, flags: cards.map(c => c.flag), followUp: expect.stringContaining('endpoint') }]);
        const summary = reviewSummary(index, grouped);
        expect(summary).toContain('ingested unknown');
        expect(summary).not.toContain('example.invalid');
    }
    const card = rows[0];
    const data = [
        { ...rapm, read: 'nba/playoff_series_teams' },
        { ...rapm, read: 'mbb/tournament_run_players' },
        { ...rapm, read: 'mbb/coach_seasons' },
        { ...rapm, read: 'wbb/coach_seasons', status: 'fail' },
        { ...rapm, read: 'nba/teams', status: 'pass' },
    ];
    const sources = reviewQueue([{ ...card, checks: { ...card.checks, E1: { reads: data } } }], {}).sources;
    expect(sources.map(s => s.followUp)).toEqual([
        expect.stringContaining('postseason'), expect.stringContaining('postseason'),
        expect.stringContaining('coaching roster'), expect.stringContaining('endpoint'),
    ]);
});

// Replay the rollout window of #929 against the actual gate with an offline gh stub.
// Keep the dates and IDs from Actions. The runner controls govern scheduling, not card grades.
const workflow = readFileSync(new URL('../../.github/workflows/flag-evidence.yml', import.meta.url), 'utf8').replaceAll('\r', '');
const gate = workflow.split('run: |\n')[1].split('\n  evidence:')[0].replace(/^          /gm, '');
const tools = spawnSync(workflowBash, ['-c', 'jq --version']).status === 0;
test.skipIf(!tools && !process.env.CI)('an unrelated deploy overtaking a long measurement queues exactly the new build', async () => {
    const stub = `
    node() { echo "$DEPLOYS"; }
    gh() {
        case "$2" in
            */compare/*) echo "$CHANGED_FILE" ;;
            */flag-evidence.yml/*) echo "$EVIDENCE" ;;
            */jobs) echo "$JOBS" ;;
            *) exit 1 ;;
        esac
    }
    `;
    const run = promisify(execFile);
    const check = async (conclusion: string | null, latest = '51041116270', attempt = '1', file = 'astro/src/components/routes/GlossaryRoute.astro', job = 'evidence') => {
        const result = await run(workflowBash, ['-eo', 'pipefail', '-c', stub + gate.replaceAll('>> "$GITHUB_OUTPUT"', '')], { encoding: 'utf8', env: {
            ...workflowEnv(), CHANGED_FILE: file, EVENT: 'workflow_run', SHA: 'aee691b47', REPO: 'saiemgilani/game-on-paper-app',
            GITHUB_STEP_SUMMARY: '/dev/null', ATTEMPT: attempt,
            GITHUB_RUN_ID: '51042251402', START: '2026-12-22T11:03:54Z', DEPLOY_ID: '51041116270',
            DEPLOYS: JSON.stringify([
                { build: 'aee691b47-' + latest, attempt: Number(attempt), success: true },
                { build: '6bb84172b-51041116272', attempt: 1, success: true },
            ]),
            EVIDENCE: JSON.stringify({ workflow_runs: [{
                id: 51031248506, event: 'workflow_run', status: conclusion ? 'completed' : 'in_progress',
                updated_at: '2026-12-22T10:55:00Z', conclusion,
            }] }),
            JOBS: JSON.stringify({ jobs: [{ name: job, conclusion,
                completed_at: conclusion ? '2026-12-22T10:55:00Z' : null }] }),
        } });
        return result.stdout;
    };
    // Isolated environments and no shared files. Run independent workflow
    // invocations together so Git Bash startup doesn't consume six timeouts.
    await Promise.all([
        expect(check(null)).resolves.toContain('run=true'),
        expect(check(null, undefined, undefined, undefined, 'settle')).resolves.toContain('run=true'),
        expect(check(null, undefined, undefined, undefined, 'lighthouse-2')).resolves.toContain('run=true'),
        expect(check('cancelled')).resolves.toContain('run=true'),
        expect(check('success', undefined, undefined, undefined, 'Publication / retained')).resolves.toContain('run=true'),
        expect(check('success', undefined, undefined, undefined, 'Publication / published')).resolves.toContain('run=false'),
        expect(check('skipped')).resolves.toContain('run=false'),
        expect(check('skipped', '51041116270', '1', 'astro/scripts/lib/basketball-season-report.mjs')).resolves.toContain('run=true'),
        expect(check('skipped', '51041116270', '2')).resolves.toContain('run=true'),
        expect(check(null, '51041116271')).resolves.toContain('run=false'),
    ]);
}, 30_000);

// The daily run of December 29, 2026 (ba548624, deploy 52442587955) ran on one machine and left 147 of 296 cards unmeasured.
test.skipIf(!tools && !process.env.CI)('the daily run splits like a deploy run once production serves its commit, and stays serial otherwise', async () => {
    const sha = 'ba54862449dffbdbe98d016b32e3286e6018bb18';
    const check = async (event: string, build: string, { enabled = 'true', read = 'echo "$DEPLOYS"' } = {}) => (await promisify(execFile)(workflowBash,
        ['-eo', 'pipefail', '-c', `node() { ${read}; }\n` + gate.replaceAll('>> "$GITHUB_OUTPUT"', '')], { encoding: 'utf8', env: {
            ...workflowEnv(), EVENT: event, GITHUB_SHA: sha, PRODUCTION_ENABLED: enabled, GITHUB_STEP_SUMMARY: '/dev/null',
            DEPLOYS: JSON.stringify([{ build, attempt: 2, success: true }, { build: 'd6668e5-1', attempt: 1, success: true }]),
        } })).stdout.trim().split('\n');
    const build = sha + '-52442587955';
    const serial = ['run=true'];
    await Promise.all([
        expect(check('schedule', build)).resolves.toEqual(['run=true', 'sha=' + sha, 'deploy=52442587955', 'attempt=2', 'shard=true']),
        // main is ahead of production, no key for production, deployment history unreadable
        expect(check('schedule', 'd6668e5b0a0e6f0f4b0c1b9f0b8d2a4b6c8e0f12-52423158110')).resolves.toEqual(serial),
        expect(check('schedule', build, { enabled: 'false' })).resolves.toEqual(serial),
        expect(check('schedule', build, { read: 'return 1' })).resolves.toEqual(serial),
        expect(check('workflow_dispatch', build)).resolves.toEqual(serial),
    ]);
}, 30_000);

test('every step after the gate reads the deployment it pinned, never the triggering event', () => {
    const [head, rest] = workflow.split('\n  evidence:\n');
    expect(rest).not.toContain('workflow_run');
    // a misspelled output is an empty string to GitHub, which would quietly skip the deployment checks
    const declared = [...head.matchAll(/^      (\w+): \$\{\{ steps\.changed\.outputs\.(\w+) \}\}$/gm)].map(([, name, step]) => { expect(step).toBe(name); return name; });
    expect(declared).toEqual(['run', 'shard', 'sha', 'deploy', 'attempt']);
    const read = new Set([...rest.matchAll(/needs\.gate\.outputs\.(\w+)/g)].map(([, name]) => name));
    expect([...read].sort()).toEqual([...declared].sort());
});

test.skipIf(!tools && !process.env.CI)('a deployment overtaking queued shards skips the serial browser pass, including same-build retries', async () => {
    const step = workflow.split('      - name: Recheck the queued deployment')[1].split('        run: |\n')[1]
        .split('      - name: Install')[0].replace(/^          /gm, '');
    const build = '457f958bc706f7313eb472b56f20e8aee6a250e0-51431748784';
    const run = async (observed: string, replacement = '') => {
        const script = 'node() { echo "$OBSERVED"; }\n' + step.replace('>> "$GITHUB_OUTPUT"', '')
            .replace('mkdir -p "$RUNNER_TEMP/flag-evidence"', ':')
            .replace('> "$RUNNER_TEMP/flag-evidence/superseded.json"', '');
        const result = await promisify(execFile)(workflowBash, ['-eo', 'pipefail', '-c', script], { encoding: 'utf8', env: {
            ...workflowEnv(), EXPECTED_BUILD: build, EXPECTED_ATTEMPT: '1', OBSERVED: observed, REPLACEMENT: replacement, GITHUB_STEP_SUMMARY: '/dev/null',
        } });
        return result.stdout;
    };
    const next = 'a770f4f9f6a69f5a5b20486a40877dc0796c8a45-51445522912';
    await Promise.all([
        expect(run(build + ' 1 1798058400000')).resolves.toBe(''),
        expect(run(build + ' 2 1798058400000')).resolves.toContain('retained=true'),
        expect(run(next + ' 1 1798058400000')).resolves.toContain('retained=true'),
        expect(run(build + ' 1 1798058400000', JSON.stringify({ build: next, attempt: 1 }))).resolves.toContain('retained=true'),
    ]);
});

test('partial dispatches cannot replace pending full refreshes', () => {
    expect(workflow).toContain("inputs.flags != '' && 'flag-evidence-partial' || 'flag-evidence'");
    expect(workflow).toContain("format('flag-evidence-retained-{0}', github.run_id)");
    expect(workflow).toContain('cancel-in-progress: false');
});

test('groups namespace and explicit prerequisite reviews, keeping external requirements and gates visible', () => {
    const row = (flag: string, requires: string[] = []) => ({
        flag, requires, leagues: ['nba'], gates: ['owner-decision'], owner: 'basketball', surfaces: ['plus'],
    });
    const groups = { basketball: { nba: 'preview', hub: 'preview' }, subscriptions: { pro: 'on' } };
    const items = [row('today', ['hub', 'pro']), row('hub'), row('nba')];
    const { reviewBatches: batches } = reviewBatches(items, groups);
    expect(batches.map(round => round.map(item => item.flag))).toEqual([['nba'], ['hub'], ['today']]);
    expect(batches[2][0]).toMatchObject({ decision: null, gates: ['owner-decision'], prerequisites: [
        { flag: 'hub', state: 'preview' }, { flag: 'pro', state: 'on' }, { flag: 'nba', state: 'preview' },
    ] });
    const cycle = reviewBatches([...items, row('a', ['b']), row('b', ['a']), row('c', ['b'])], groups);
    expect(cycle.reviewBatches).toEqual(batches);
    expect(cycle.unresolvedPrerequisites).toEqual(['a', 'b', 'c']);
});

test('the owner queue preserves gates and groups both missing props probes without changing grades', () => {
    const row = { flag: 'nfl-props', owner: 'football', data: 'fail', gates: ['owner-decision'] };
    const queue = { flags: [row, { ...row, flag: 'admin-access', data: 'n/a', gates: [] }], sources: [
        { read: 'nfl/player_props', status: 'fail', flags: ['nfl-props'] },
        { read: 'nfl/player_props?season=2026&game_id=401873094', status: 'fail', flags: ['nfl-props'] },
    ] };
    const actions = followUps(queue);
    expect(actions.sources).toEqual([{ read: 'nfl/player_props', probes: 2, status: 'fail', flags: ['nfl-props'] }]);
    expect(actions.manual.football).toEqual([{ flag: 'nfl-props', gates: ['owner-decision'] }]);
    expect(actions.grades).toEqual({ pass: 0, warn: 0, fail: 1, unmeasured: 1 });
    expect(actions.otherChecks).toEqual(['admin-access']);
    expect(queue.sources).toHaveLength(2);
});

test('owner tasks preserve independent source and access gaps without exposing raw messages', () => {
    const checks = { E1: { status: 'fail' }, E2: { loads: [{ ok: false, http: 404 },
        { ok: null, problems: ['not measured: needs a verified pro test session'] }] },
        E5: { complete: false, shots: [{ error: 'not taken: this page requires private visual review' }] } };
    expect(verificationNeeds({ flag: 'nfl-props', checks })).toEqual([
        'private visual review', 'entitled test session', 'NFL props publisher',
    ]);
    expect(verificationNeeds({ flag: 'nba-team-cap-sheet', checks })).toContain('cap token, release and team mapping');
    const task = (flag: string, reason: string) => verificationNeeds({ flag, checks: {
        E1: { status: 'pass' }, E2: { loads: [{ ok: null, problems: ['not measured: ' + reason] }] },
    } });
    expect(task('admin-access', 'preview redirects to admin login by design; owner verification required')).toEqual(['owner login']);
    for (const flag of ['game-finder', 'season-finder-v2', 'admin-access', 'bball-latest-strip', 'nfl-props']) {
        expect(task(flag, 'Cloudflare answered HTTP 403')).toEqual([]);
        expect(task(flag, 'needs an entitlement the job does not hold (redirected to /pricing)')).toEqual(['entitled test session']);
    }
    expect(verificationNeeds({ flag: 'bball-latest-strip', checks: { ...checks,
        E2: { reason: 'not measured: no live NBA game on the schedule, only the final control was checked', loads: [{ ok: true }] },
    } })).toContain('live game');
    expect(verificationNeeds({ flag: 'nba-team-cap-sheet',
        checks: { E1: { status: 'pass' }, E2: { loads: [{ ok: true, http: 200 }] } } })).toEqual([]);
});

test('an interrupted or repeated route keeps every failure without borrowing adjacent timings', () => {
    const route = '/nba/game/401909088';
    const card = (flag: string, routes: object[], loads: object[] = []) => ({
        flag, manifest: { ...FLAG_EVIDENCE[flag], routes: [route] }, automated_state: 'incomplete',
        checks: { E1: { status: 'pass' }, E4: { status: 'pass' }, E2: { loads }, E3: { routes } },
    });
    const slow = { route, status: 'fail', runs: 3, lcp_ms: 4968, cls: 0, failed_runs: 2 };
    const shift = { ...slow, lcp_ms: 2200, cls: 0.276 };
    const pass = { ...slow, status: 'pass', failed_runs: 0, lcp_ms: 2300 };
    const aborted = { route, status: 'fail', runs: 0 };
    for (const samples of [[slow, pass], [pass, slow]]) {
        const row = reviewQueue([card('bball-lines', samples)], {}).routes[0];
        expect(row).toMatchObject({ failures: ['bball-lines'], unmeasured: ['bball-lines'], lcp_ms: 4968 });
    }
    const a = card('bball-lines', [slow, aborted], [{ route, ok: false, http: 503 }]);
    const b = card('bball-props', [shift]);
    for (const cards of [[a, b], [b, a]]) {
        expect(reviewQueue(cards, {}).routes[0]).toMatchObject({
            lcp_ms: 2200, cls: 0.276, noTrialFailures: ['bball-lines'], httpErrors: [503],
        });
    }
});
