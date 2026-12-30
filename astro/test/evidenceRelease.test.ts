import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { releaseReview, routeCoverage, saveReleaseReview } from '../scripts/lib/evidence-release.mjs';
import { maxAge } from '../scripts/lib/evidence-health.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { flagGroups } from '../src/features/flags/registry';

// Replay real grades against today's policies. The December 4 fixture predates
// build tracking, so this only exercises proposals, never certification.
const archive = new URL('./fixtures/flag-evidence/index-2026-12-04.json.gz', import.meta.url);
const captured = JSON.parse(gunzipSync(readFileSync(archive)).toString());
const measured = Date.parse(captured.generated_at);

test('served route counts distinguish absent, mixed and superseded reads without logging URLs', () => {
    const paths = [...new Set(Object.values(FLAG_EVIDENCE).flatMap(m => m.routes))].slice(0, 4);
    const [a, b, c] = paths;
    expect(new Set(paths).size).toBe(4);
    const card = { routes: paths, servedVersions: { [a]: ['old'], [b]: ['old', 'current'], [c]: ['current'] } };
    const result = routeCoverage({ flags: { first: card } }, { first: { routes: paths }, absent: { routes: [a] } }, 'current');
    expect(result.totals).toEqual({ matched: 1, different: 1, mixed: 1, missing: 2 });
    expect(result.missing).toEqual({ card: 1, route: 0, version: 1 });
    expect(result.affected.map((r: { flag: string }) => r.flag)).toEqual(['first', 'absent']);
    expect(result.distinctAffectedRoutes).toBe(3);
    expect(result.shared).toEqual([['first', 'absent']]);
    expect(JSON.stringify(result)).not.toContain(a);
});
test('an old card lacking a route is distinct from an incomplete measurement', () => {
    const routes = [...new Set(Object.values(FLAG_EVIDENCE).flatMap(m => m.routes))].slice(0, 2);
    const flags = { old: { routes: [routes[0]], servedVersions: { [routes[0]]: [] } } };
    const result = routeCoverage({ flags }, { old: { routes } }, 'current');
    expect(result.missing).toEqual({ card: 0, route: 1, version: 1 });
    expect(result.totals.missing).toBe(2);
});

test('preserves each anchor gate but counts each affected document and flag once', () => {
    const path = '/game/401729745';
    const result = routeCoverage({}, {
        game: { routes: [path, path + '#decision-summary-panel', path + '?view=all'] },
        decisions: { routes: [path + '#decision-summary-panel'] },
    }, 'current');
    expect(result.totals.missing).toBe(4);
    expect(result.distinctAffectedRoutes).toBe(2);
    expect(result.shared).toEqual([['game', 'decisions']]);
    expect(JSON.stringify(result)).not.toContain(path);
});

const live = {
    completed: measured, index: { ...captured, lastFullProduction: { generated_at: captured.generated_at } },
};
const names = ['nba', 'bball-nba-cup', 'agent-demo', 'slate-sorts', 'gop-plus'];
// the league and one page inside it as they were in preview, so the dependency rule is tested after they open too
const LEAGUE_ENTRIES = {
    nba: { leagues: ['nba'], routes: ['/nba'], reads: ['nba/schedule'], gates: ['design-owner-signoff'] },
    'bball-nba-cup': { leagues: ['nba'], routes: ['/nba/cup'], reads: ['nba/cup_standings'], requires: ['nba'] },
};
const registry = { FLAG_EVIDENCE: { ...LEAGUE_ENTRIES, ...FLAG_EVIDENCE },
    flagGroups: { ...flagGroups, basketball: { ...flagGroups.basketball, nba: 'preview', 'bball-nba-cup': 'preview' } },
    FLAGS: Object.fromEntries(names.map(name => [name, 'preview'])) };

test('batch proposals keep owner decisions blank and hold even passing flags for preview dependencies and manual gates', () => {
    const report = releaseReview(live, registry, measured, []);
    expect(report.rounds.flat()).toHaveLength(names.length);
    expect(report.totals).toEqual({ release: 0, retain: 4, retire: 1 });
    expect(report.expiresAt).toBe(new Date(measured + maxAge).toISOString());
    for (const row of report.rounds.flat()) expect(row).toMatchObject({ decision: null, reason: null });
    expect(report.rounds[0]).toEqual(expect.arrayContaining([
        expect.objectContaining({ flag: 'slate-sorts', recommendation: 'retain', gates: ['live-game-check'] }),
        expect.objectContaining({ flag: 'agent-demo', recommendation: 'retire' }),
        expect.objectContaining({ flag: 'nba', recommendation: 'retain', gates: ['design-owner-signoff'] }),
        expect.objectContaining({ flag: 'gop-plus', recommendation: 'retain', reasons: expect.arrayContaining([expect.stringContaining('E2 (missing)')]) }),
    ]));
    expect(report.rounds[1][0]).toMatchObject({ flag: 'bball-nba-cup', recommendation: 'retain', reasons: expect.arrayContaining(['Enable first: nba']) });
});

test('missing or warning grades cannot use an aggregate pass to release a card', () => {
    const card = captured.flags['slate-sorts'];
    // Isolate the grade policy from this flag's separate live-game review.
    const policy = {
        ...registry, FLAGS: { 'slate-sorts': 'preview' },
        FLAG_EVIDENCE: { 'slate-sorts': { ...FLAG_EVIDENCE['slate-sorts'], gates: [] } },
    };
    expect(releaseReview(live, policy, measured, []).totals.release).toBe(1);
    const plusOnly = {
        ...policy, FLAG_EVIDENCE: { 'slate-sorts': { ...policy.FLAG_EVIDENCE['slate-sorts'], viewer: 'plus' } },
    };
    const restricted = releaseReview(live, plusOnly, measured, []);
    expect(restricted.privateReview).toEqual(['slate-sorts']);
    expect(restricted.rounds[0][0]).toMatchObject({ viewer: 'plus', recommendation: 'retain',
        reasons: [expect.stringContaining('privately')], decision: null });
    const withheld = releaseReview(live, {
        ...policy, FLAG_EVIDENCE: { 'slate-sorts': { ...policy.FLAG_EVIDENCE['slate-sorts'], privateShots: true } },
    }, measured, []);
    expect(withheld.privateReview).toEqual(['slate-sorts']);
    expect(withheld.rounds[0][0]).toMatchObject({ recommendation: 'retain', reasons: [expect.stringContaining('withheld')] });
    for (const statuses of [undefined, { ...card.statuses, E3: 'warn' }]) {
        const index = { ...live.index, flags: { 'slate-sorts': { ...card, statuses } } };
        const report = releaseReview({ ...live, index }, policy, measured, []);
        expect(report.rounds[0][0]).toMatchObject({ recommendation: 'retain', reasons: expect.arrayContaining([expect.stringContaining('E3')]) });
    }
});

test.each([
    ['absent', {}],
    ['stale', live.index],
] as const)('an uncertified index with %s cards produces only holds and no stale grades', (_label, index) => {
    const review = releaseReview({ ...live, index }, registry, measured, ['awaiting full production evidence']);
    expect(review).toMatchObject({ certified: false, expiresAt: null, totals: { release: 0, retire: 0, retain: names.length } });
    for (const row of review.rounds.flat()) expect(row.measuredAt).toBeNull();
});

test('a changed publication or a measurement expiring during verification leaves no review file', () => {
    const output = new URL('./fixtures/flag-evidence/not-published.json', import.meta.url);
    const report = { ...releaseReview(live, registry, measured, []), expiresAt: new Date(0).toISOString() };
    expect(() => saveReleaseReview(output, { verify() { throw new Error('Publication changed'); } }, report)).toThrow('Publication changed');
    expect(() => saveReleaseReview(output, { verify() {} }, report)).toThrow('expired');
    expect(existsSync(output)).toBe(false);
});
