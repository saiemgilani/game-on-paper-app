import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { selectedFlags, snapshot, validateAudit, weeklySummary } from '../scripts/lib/flag-governance.mjs';
import { nestedChecks } from '../scripts/lib/flag-nesting.mjs';
import { lifecycle, queues } from '../src/admin/flagLifecycle';
import { FLAGS } from '../src/features/flags/registry';
import { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS } from '../src/utils/features';

test('every registry entry has a workstream, policy and review condition', () => {
    const { flags } = lifecycle();
    expect(flags.map(r => r.name).sort()).toEqual(Object.keys(FLAGS).sort());
    for (const row of flags) {
        expect(row.owner).toMatch(/^[a-z]+$/);
        expect(row.kind).toMatch(/^(release|entitlement|operational|migration|experiment)$/);
        expect(row.condition.trim().length).toBeGreaterThan(0);
        if ([BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS].some(group => group.has(row.name)))
            expect(row.kind).toBe('entitlement');
    }
    expect(flags.find(r => r.name === 'admin-flag-lifecycle')?.kind).toBe('operational');
});

const sample = {
    name: 'sample', state: 'on', kind: 'release', condition: 'Confirm rollback.', owner: 'platform',
    eligible: true, ageDays: 30, firstSeen: '2026-09-30', stateSince: '2026-11-27',
    blockers: [], errors: [], references: 1, resolverGate: null,
};
const audit = {
    shallow: false, unknown: [], rows: [sample, { ...sample, name: 'another' }],
    retired: [{ name: 'former', retired: '2026-12-26', sha: 'a'.repeat(40) }],
};

test('draft selection fails closed on any ineligible or malformed entry', () => {
    expect(selectedFlags(audit, 'sample another')).toEqual(['sample', 'another']);
    for (const input of ['', 'sample another;', 'sample --apply', 'sample sample', 'a b c d e f', 'sample missing'])
        expect(() => selectedFlags(audit, input)).toThrow();
    for (const change of [{ eligible: false }, { ageDays: 29 }, { ageDays: null }, { kind: 'operational' },
        { blockers: ['review'] }, { resolverGate: 'plus' }, { state: 'preview' }, { state: 'off' }]) {
        const rows = [sample, { ...audit.rows[1], ...change }];
        expect(() => selectedFlags({ ...audit, rows }, 'sample another')).toThrow();
    }
    for (const change of [{ shallow: true }, { unknown: ['removed'] }, { rows: [] },
        { rows: [sample, sample] }, { rows: [{ ...sample, condition: '' }] }])
        expect(() => validateAudit({ ...audit, ...change })).toThrow();
});

test('reports and dashboards distinguish old previews, controls and unverified history', () => {
    const report = {
        ...audit, rows: [...audit.rows, { ...sample, name: 'old', state: 'preview', ageDays: 90, eligible: false }],
    };
    const summary = weeklySummary(report, new Set(['sample', 'another', 'former', 'other']));
    expect(summary).toContain('Preview for 90+ days (1)');
    expect(summary).toContain('1 added and 2 removed (net -1)');
    const manual = { ...sample, eligible: false, consumers: ['src/routes/player.ts', 'src/file.md#untrusted', 'src/pages/[id].astro'] };
    const guidance = weeklySummary({ ...audit, rows: [manual] }, new Set());
    expect(guidance).toContain('src/routes/player.ts');
    expect(guidance).toContain('src/pages/[id].astro');
    expect(guidance).not.toContain('untrusted');
    const stale = snapshot(report, '2026-12-27');
    expect(lifecycle(stale).observed).toBeUndefined();
    const real = lifecycle().flags;
    const copy = snapshot({ ...audit, rows: real.map(r => ({ ...sample, ...r, eligible: false, ageDays: 90 })) }, '2026-12-27');
    const view = lifecycle(copy);
    expect(view.retired).toEqual(audit.retired);
    expect(view.observed).toBe('2026-12-27');
    const duplicate = { ...copy, rows: [copy.rows[1], ...copy.rows.slice(1)] };
    expect(lifecycle(duplicate).observed).toBeUndefined();
    const stalePolicy = { ...copy, rows: [{ ...copy.rows[0], kind: 'unclassified' }, ...copy.rows.slice(1)] };
    expect(lifecycle(stalePolicy).observed).toBeUndefined();
    const matches = (id: string) => view.flags.filter(queues.find(queue => queue.id === id)!.match);
    expect(matches('ready')).toHaveLength(0);
    expect(matches('older')).toEqual(view.flags.filter(row => row.state === 'on'));
    expect(matches('recent')).toHaveLength(0);
    expect(matches('stale')).toEqual(matches('preview'));
    expect(matches('controls').some(row => row.name === 'admin-access')).toBe(true);
});

test('owner review hides stale or contradictory readiness and distinguishes shared releases', () => {
    const stamp = '2026-12-27';
    const now = Date.parse(stamp);
    const real = lifecycle().flags;
    const release = real.find(r => r.kind === 'release' && r.state === 'on')!;
    const component = 'src/components/game/GameHeader.astro';
    const copy = snapshot({ ...audit, rows: real.map(r => ({ ...sample, ...r, eligible: r === release,
        consumers: [component], component })) }, stamp);
    const index = copy.rows.findIndex((r: { name: string }) => r.name === release.name);
    const status = (delta: number) => lifecycle(copy, now + delta * 86400000).flags.find(r => r.name === release.name)?.review;
    const row = copy.rows[index];
    expect(status(0)).toBe('Ready for review');
    expect(status(7)).toBe('Ready for review');
    expect(status(8)).toBe('Refresh audit');
    expect(status(-1)).toBe('Refresh audit');
    row.ageDays = 29;
    expect(status(0)).toBe('Verify history');
    row.stateSince = '2026-11-28';
    expect(status(0)).toBe('Observing');
    row.blockers = ['expected a single Astro consumer'];
    row.consumerCount = 2;
    row.consumers.push('src/pages/index.astro');
    expect(status(0)).toBe('Manual review');
    const view = lifecycle(copy, now);
    const shared = queues.find(q => q.id === 'shared')!;
    expect(view.flags.filter(shared.match).map(r => r.name)).toEqual([release.name]);
    expect(view.flags.filter(queues.find(q => q.id === 'ready')!.match)).toHaveLength(0);
    const missingCommit = { ...copy, retired: [{ ...audit.retired[0], sha: 'unknown' }] };
    expect(lifecycle(missingCommit, now).observed).toBeUndefined();
    row.owner = 'unknown';
    expect(lifecycle(copy, now).observed).toBeUndefined();
    expect(lifecycle({ ...copy, observed: 'not a day' }, now).observed).toBeUndefined();
});

test('show bounded source paths and direct weekly reviewers to shared code or missing history', () => {
    const paths = Array.from({ length: 10 }, (_, i) => 'src/pages/Game' + i + '.astro');
    const row = { ...sample, eligible: false, blockers: ['expected a single Astro consumer'],
        consumers: [...paths, ...paths, 'src/../private.ts', 'src/routes/player.ts#untrusted'] };
    const report = { ...audit, rows: [row] };
    const output = snapshot(report, '2026-12-27');
    expect(output.rows[0].consumers).toEqual(paths.slice(0, 8));
    expect(output.rows[0].consumerCount).toBe(10);
    const summary = weeklySummary(report, new Set());
    expect(summary).toContain('1 of 1 older releases need manual review');
    expect(summary).toContain('Review shared callers together');
    expect(summary).toContain('2 more files');
    expect(summary).not.toMatch(/private|untrusted/);
    row.blockers.push('incomplete history');
    expect(weeklySummary(report, new Set())).toContain('Verify the full state history');
});

test('advisory nested checks distinguish repeated positive checks from other viewers and callbacks', () => {
    const gate = "isFeatureEnabled('same', Astro.locals)";
    expect(nestedChecks('Page.astro', `{${gate} && <div>{${gate} && <section/>}</div>}`)).toHaveLength(1);
    expect(nestedChecks('flag.ts', `if (${gate}) {const x = ${gate};}`)).toHaveLength(1);
    expect(nestedChecks('flag.ts', `if (${gate}) {const x = isFeatureEnabled('same', locals); const y = () => ${gate};} else if (${gate}) {}`)).toEqual([]);
});

test('the scheduled report has no write path and only owner dispatch on main can propose a draft', () => {
    const file = readFileSync(new URL('../../.github/workflows/flag-lifecycle.yml', import.meta.url), 'utf8');
    const [report, draft] = file.split('\n  draft:');
    expect(report).not.toMatch(/: write|--apply|git push/);
    expect(draft).toContain("github.event_name == 'workflow_dispatch'");
    expect(draft).toContain('github.actor == github.repository_owner');
    expect(draft).toContain('github.triggering_actor == github.repository_owner');
    expect(draft).toContain("github.ref == 'refs/heads/main'");
    expect(draft).toContain('persist-credentials: false');
    expect(draft).toContain('queue: max');
    expect(draft).toContain('pulls/$number/files?per_page=100');
    expect(draft.match(/^ +check_publication$/gm)).toHaveLength(2);
    expect(draft).toContain('gh pr create --draft');
    expect(file).not.toContain('gh pr merge');
});
