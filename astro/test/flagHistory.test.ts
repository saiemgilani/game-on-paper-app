import { expect, test, vi } from 'vitest';
import { scanChanges } from '../scripts/lib/flag-history.mjs';
import { timingSummary } from '../scripts/lib/evidence-timing.mjs';
import captured from './fixtures/flag-evidence/deploy-completions-2026-12-22.json';
import { deployments, resolveDeployments, requireServedBuild } from '../scripts/lib/live-publication.mjs';

test('assigns only changed markers to the PR that touched them', async () => {
    const flags = new Map(['nba', 'player-profile-tiles', 'usage-leaderboard'].map(f => [f, new Set<number>()]));
    await scanChanges([
        '\0feat: add tiles (#941)',
        "+  'player-profile-tiles': 'preview',",
        "+  const league = 'nba';",
        "-  if (isFeatureEnabled('usage-leaderboard')) return;",
        '+  <div data-flag="player-profile-tiles"/>',
        '\0local unnumbered change',
        "+  flag: 'nba',",
        '\0feat: move flags (#940)',
        "   'nba': 'preview',",
        "+  [{flag: 'usage-leaderboard'}, {flag: 'player-profile-tiles'}]",
    ], flags);
    expect([...flags.get('nba')!]).toEqual([]);
    expect([...flags.get('player-profile-tiles')!]).toEqual([941, 940]);
    expect([...flags.get('usage-leaderboard')!]).toEqual([941, 940]);
});

// Both September runs received metadata updates after #952 deployed.
// Actual web job timestamps from the attempt-specific Actions jobs API.
const runs = captured.map(row => row.run);
const jobs = (run: typeof runs[number]) => captured.find(row => row.run.id === run.id)!.jobs;

test('deployment completion takes precedence over run id and late metadata updates', () => {
    const completed = resolveDeployments(runs, jobs, 2);
    expect(completed.map(r => r.build)).toEqual([
        '9162162e188a5944cc4cc1693b1aa5814f1a9fa4-51142542973',
        '1963176a00bd8367789b16083d00a1dfc34f561d-51139682928',
    ]);
    expect(() => resolveDeployments([], jobs)).toThrow();
});

test('page drift cannot hide a second copy of the same deployment', () => {
    expect(() => resolveDeployments([...runs, { ...runs[0], status: 'in_progress' }], jobs)).toThrow(/paging/);
});

test('page drift restarts from page one and only the fresh complete capture can win', () => {
    const first = [runs[1], runs[1]].map(r => JSON.stringify(r)).join('\n');
    const read = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(JSON.stringify(runs[0]))
        .mockReturnValueOnce(JSON.stringify({ total_count: jobs(runs[0]).length, jobs: jobs(runs[0]) }));
    expect(deployments(1, read)).toEqual(resolveDeployments([runs[0]], jobs));
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.calls[0]).toEqual(read.mock.calls[1]);
    expect(read.mock.calls[2][0][0]).toContain('/runs/' + runs[0].id + '/');
});

test('a second unstable history stops before any job lookups', () => {
    const read = vi.fn().mockReturnValue([runs[0], runs[0]].map(r => JSON.stringify(r)).join('\n'));
    expect(() => deployments(1, read)).toThrow(/paging/);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0]).toEqual(read.mock.calls[1]);
});

test('the first skipped deploy job cannot conceal a second attempt', () => {
    const web = jobs(runs[0])[0];
    const failed = { ...runs[0], conclusion: 'failure' };
    expect(() => resolveDeployments([failed, runs[1]], (run: typeof failed) => run.id === failed.id
        ? [{ ...web, conclusion: 'skipped' }, web] : jobs(run))).toThrow(/deploy-web/);
});

test('deployment and job clocks require valid UTC dates', () => {
    const stamp = '2026-02-30T01:02:03Z';
    expect(() => resolveDeployments([{ ...runs[0], updated_at: stamp }], jobs)).toThrow(/history/);
    expect(() => resolveDeployments([runs[0]], () => [{ ...jobs(runs[0])[0], completed_at: stamp }])).toThrow(/attempt/);
});

test('a partial jobs page cannot prove that smoke checks passed', () => {
    const read = vi.fn().mockReturnValueOnce(JSON.stringify(runs[0]))
        .mockReturnValueOnce(JSON.stringify({ total_count: jobs(runs[0]).length + 1, jobs: jobs(runs[0]) }));
    expect(() => deployments(1, read)).toThrow(/Incomplete/);
});

test('failed or cancelled smoke steps invalidate a nominally green workflow', () => {
    for (const conclusion of ['failure', 'cancelled']) {
        const web = { ...jobs(runs[0])[0], steps: [{ name: 'Smoke check the site', conclusion }] };
        expect(() => resolveDeployments([runs[0]], () => [web])).toThrow(/smoke/);
    }
});

test('an older rerun wins only when its own web attempt completed last', () => {
    const previous = runs[1];
    const rerun = { ...previous, run_attempt: 2, updated_at: '2026-12-22T19:39:00Z' };
    const current = [runs[0], rerun];
    const web = { ...jobs(previous)[0], run_attempt: 2, completed_at: '2026-12-22T19:38:00Z' };
    const withJob = (j: typeof web) => (run: typeof previous) => run.id === previous.id ? [j] : jobs(run);
    expect(resolveDeployments(current, withJob(web))[0]).toMatchObject({ attempt: 2, build: previous.head_sha + '-' + previous.id });
    expect(() => resolveDeployments(current, jobs)).toThrow(/attempt/);
    expect(() => resolveDeployments([runs[0], { ...rerun, conclusion: 'failure' }], () => [])).toThrow(/deploy-web/);
    expect(() => resolveDeployments([runs[0], { ...rerun, status: 'in_progress' }], jobs)).toThrow(/pending/);
    for (const name of ['Incomplete Web smoke coverage', 'Incomplete API smoke coverage']) {
        const flagged = (conclusion: string) => [{ ...web, steps: [{ name, conclusion }] }];
        expect(() => resolveDeployments([rerun], () => flagged('success'))).toThrow(/skipped smoke/);
        expect(resolveDeployments([rerun], () => flagged('skipped'))[0].attempt).toBe(2);
    }
    expect(() => resolveDeployments(current, withJob({ ...web, completed_at: jobs(runs[0])[0].completed_at }))).toThrow(/Ambiguous/);
    expect(() => resolveDeployments(current, withJob({ ...web, conclusion: 'failure' }))).toThrow(/failed/);
    expect(() => resolveDeployments([...current.slice(0, 1), { ...rerun, conclusion: 'failure' }], withJob(web))).toThrow(/failed/);
});

test('reports slow routes even if the last timing record was interrupted', () => {
    const summary = timingSummary([
        '{"phase":"page","route":"/nba?private","ms":101}',
        '{"phase":"page","route":"/nfl","ms":1400}',
        '{"phase":"lighthouse","route":"/<hidden>","ms":3000,"runs":0}',
        '{"phase":',
    ].join('\n'));
    expect(summary).toContain('1.5 cumulative seconds');
    expect(summary.indexOf('/nfl')).toBeLessThan(summary.indexOf('/nba'));
    expect(summary).not.toMatch(/hidden|private/);
    expect(summary).toContain('0 measured runs');
    expect(summary).toContain('omitted · 1');
});

test('even complete cards for the last successful deploy require a matching serving observation', () => {
    const build = 'a'.repeat(40) + '-10';
    expect(() => requireServedBuild(build, undefined)).toThrow(/app_version/);
    expect(() => requireServedBuild(build, 'a'.repeat(40) + '-11')).toThrow(/Serving build/);
    expect(() => requireServedBuild(build, build)).not.toThrow();
});

test('timing review separates repeated paths from individual costs and unrecorded trials', () => {
    // Recorded page samples from flag-evidence-52775216062.
    const rows = [
        { phase: 'page', route: '/territory', ms: 7675 },
        { phase: 'page', route: '/territory?season=2025&week=0', ms: 10650 },
        { phase: 'page', route: '/territory?season=2025', ms: 10234 },
        { phase: 'lighthouse', route: '/territory', ms: 34648, runs: 3 },
        { phase: 'lighthouse', route: '/territory?private', ms: 1200, runs: 0 },
        { phase: 'lighthouse', route: '//private.site', ms: 700 },
        { phase: 'lighthouse', route: '/bad', ms: 9999, runs: -1 },
    ];
    const summary = timingSummary(rows.map(row => JSON.stringify(row)).join('\n'));
    expect(summary).toContain('3 samples · 28.6 s');
    expect(summary).toContain('2 samples · 35.8 s');
    expect(summary).toContain('Samples without runs · 1 · 1.2 s · Unknown run counts · 1');
    expect(summary).toContain('omitted · 1');
    expect(summary).not.toMatch(/private|season|week|bad/);
});
