import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { combineShards, coordinatePaths, identity, sample, shardDeadline, shardPlan, shardSummary } from '../scripts/lib/evidence-shards.mjs';
import { gradeVitals } from '../scripts/lib/flag-evidence-checks.mjs';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { FLAGS } from '../src/features/flags/registry';

// Production card bball-schedule-effect on pr-previews, build c3f733312-51197673772.
// Both team pages share the rendered route with other panels. The fragment
// identifies a panel on the card but never affects a Lighthouse request.
const duke = '/mbb/team/150?season=2025';
const carolina = '/wbb/team/2579?season=2025';
const key = identity('c3f7333123594b95c508f4b6ce10b8e3050898c6', {
    FLAG_EVIDENCE_DEPLOY_ID: '51197673772', FLAG_EVIDENCE_DEPLOY_ATTEMPT: '1',
    GITHUB_RUN_ID: '51199641528', GITHUB_RUN_ATTEMPT: '1',
});
const captured: Record<string, { runs: number, cls: number, lcp: number }> = {
    [duke]: { runs: 3, cls: 0, lcp: 2628.762 },
    [carolina]: { runs: 3, cls: 0, lcp: 3189.811 },
};

const plan = shardPlan({ 'bball-schedule-effect': { routes: [duke, duke + '#schedule-effect', carolina + '#schedule-effect'] } });
const parts = () => plan.map((paths: string[], index: number) => ({
    index, ...key, started: index + 1, samples: paths.map(path => sample(path, captured[path], 32000)),
}));

test('shard trials leave time for the last browser process, cleanup and upload after a slow setup', () => {
    const start = 1798603576000, minute = 60_000;
    expect(shardDeadline(start + minute, String(start))).toBe(start + 65 * minute);
    expect(shardDeadline(start + 8 * minute, String(start))).toBe(start + 68 * minute);
    expect(shardDeadline(start + 69 * minute, String(start))).toBeLessThan(start + 69 * minute);
    expect(() => shardDeadline(start, 'bad')).toThrow('Invalid shard start time');
    expect(() => shardDeadline(start, start + 1)).toThrow('Invalid shard start time');
});

test('production medians and their grades survive the split and the oldest measurement starts the clock', () => {
    const result = combineShards(plan, key, parts(), 10);
    expect(result.started).toBe(1);
    expect(result.measured.size).toBe(2);
    for (const path of [duke, carolina]) {
        const v = result.measured.get(path);
        expect(v).toMatchObject(captured[path]);
        expect(gradeVitals(v.cls, v.lcp, { local: false })).toBe('warn');
    }
});

test('the live registry splits evenly, preserving season queries, independent of manifest order', () => {
    const entries = Object.entries(FLAG_EVIDENCE).filter(([f]) => FLAGS[f as keyof typeof FLAGS] === 'preview');
    const groups = shardPlan(Object.fromEntries(entries));
    expect(groups).toEqual(shardPlan(Object.fromEntries(entries.reverse())));
    expect(groups.length).toBe(4);
    const lengths = groups.map((group: string[]) => group.length);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
    const paths = groups.flat();
    expect(paths.length).toBeGreaterThan(0);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.some((path: string) => /^\/(admin|plus|pro)([/?]|$)/.test(path))).toBe(false);
    const seasons = [duke, duke.replace('2025', '2027')];
    const routes = shardPlan({ x: { routes: seasons }, y: { routes: [duke], gates: ['live-game-check'] } });
    expect(routes.flat()).toEqual([seasons[1]]);
});

test('an unmeasured path explicitly returns to the serial pass, never borrowing a partial median', async () => {
    const reports = parts();
    reports[0].samples[0] = sample(duke, { ...captured[duke], runs: 2 }, 23000);
    const batch = combineShards(plan, key, reports, 10);
    const serial = vi.fn(async () => ({ [duke]: captured[duke] }));
    const record = vi.fn();
    const result = await coordinatePaths([duke, carolina], batch, new Set(), serial, record);
    expect(serial).toHaveBeenCalledWith([duke]);
    expect(result).toEqual(captured);
    expect(record).toHaveBeenCalledExactlyOnceWith({ phase: 'lighthouse', route: carolina, ms: 32000, runs: 3 });
    expect(sample(duke, { error: 'internal details' }, 0)).toEqual({ path: duke, retry: true });
});

test('legacy combined counts still need a possible three-visit outcome', () => {
    const reports = parts();
    const row = reports[0].samples[0];
    Object.assign(row, { breaches: 3 });
    expect(() => combineShards(plan, key, reports, 10)).toThrow('median contradicts');
    Object.assign(row, { breaches: 2 });
    expect(combineShards(plan, key, reports, 10).measured.get(duke)?.breaches).toBe(2);
    Object.assign(row, { lcp: 4001, breaches: 1 });
    expect(() => combineShards(plan, key, reports, 10)).toThrow('median contradicts');
});

test('the offline summary distinguishes an interrupted queue from its tail without revealing routes', () => {
    const reports = parts();
    const rows = [duke, carolina, duke + '?season=1', carolina + '?season=2'];
    const paths = [rows, [], [], []];
    const samples = rows.map((path, i) => i === 1 ? sample(path, captured[carolina], 12345) : { path, retry: true });
    const summary = shardSummary(paths, key, reports.map((part, i) => ({ ...part, samples: i ? [] : samples })), 10);
    expect(summary.workers[0]).toEqual({ index: 0, planned: 4, measured: 1, measuredMs: 12345, maxMs: 12345,
        earlierRetries: 1, trailingRetries: 2 });
    expect(JSON.stringify(summary)).not.toContain('season');
});

test('a contradictory measurement and an unsolicited serial result cannot override the matrix', async () => {
    for (const field of [{ error: 'no report' }, { blocked: true }]) {
        const reports = parts();
        Object.assign(reports[0].samples[0], field);
        expect(() => combineShards(plan, key, reports, 10)).toThrow('Invalid Lighthouse sample');
    }
    const matrix = combineShards(plan, key, parts(), 10);
    await expect(coordinatePaths([duke], matrix, new Set(), async () => ({ [duke]: captured[carolina] }), vi.fn()))
        .rejects.toThrow('Unexpected serial route');
});

test('offline report counts only measured routes and never summarizes a superseded run', () => {
    const reports = parts();
    reports[0].samples[0] = { path: duke, retry: true };
    expect(shardSummary(plan, key, reports, 10)).toEqual({
        planned: 2, measured: 1, serialRetries: 1, grades: { pass: 0, warn: 1, fail: 0 },
        workers: reports.map(({ index, samples }) => ({
            index, planned: samples.length, measured: index === 1 ? 1 : 0, measuredMs: index === 1 ? 32000 : 0,
            maxMs: index === 1 ? 32000 : 0, earlierRetries: 0, trailingRetries: index === 0 ? 1 : 0,
        })),
    });
    expect(() => shardSummary(plan, { ...key, retry: '2' }, reports, 10)).toThrow('identity mismatch');
    Object.assign(reports[0], { conflict: { path: duke, reason: 'unexpected-build' } });
    expect(() => shardSummary(plan, key, reports, 10)).toThrow('Deployment changed');
});

test('a retry marker cannot suppress an actual measurement or an invalid sample', () => {
    for (const patch of [{ retry: true }, { retry: 'true' }, { retry: true, lcp: 0 }]) {
        const reports = parts();
        Object.assign(reports[0].samples[0], patch);
        expect(() => combineShards(plan, key, reports, 10)).toThrow('Invalid Lighthouse retry');
    }
});

test('zero paint retries at collection and fails validation in a submitted shard', () => {
    expect(sample(duke, { ...captured[duke], lcp: 0 }, 32000)).toEqual({ path: duke, retry: true });
    const reports = parts();
    Object.assign(reports[0].samples[0], { lcp: 0 });
    expect(() => combineShards(plan, key, reports, 10)).toThrow('Invalid Lighthouse sample');
});

test('a build change in any worker prevents publication', () => {
    const reports = parts();
    const conflict = { path: duke, reason: 'unexpected-build' };
    Object.assign(reports[0], { conflict });
    expect(combineShards(plan, key, reports, 10).conflict).toEqual({
        route: duke, reason: conflict.reason, phase: 'lighthouse',
    });
});

test('reject missing, reordered, cross-attempt, wrong-route or damaged measurements', () => {
    expect(() => combineShards(plan, key, parts().slice(1), 10)).toThrow();
    expect(() => combineShards(plan, key, parts().reverse(), 10)).toThrow();
    for (const field of Object.keys(key)) {
        const reports = parts();
        Object.assign(reports[0], { [field]: 'other' });
        expect(() => combineShards(plan, key, reports, 10)).toThrow();
    }
    for (const update of [{ path: carolina }, { lcp: null }, { runs: 0 }, { cls: -1 }, { ms: NaN }]) {
        const reports = parts();
        Object.assign(reports[0].samples[0], update);
        expect(() => combineShards(plan, key, reports, 10)).toThrow();
    }
    const incomplete = parts();
    incomplete[0].samples.pop();
    expect(() => combineShards(plan, key, incomplete, 10)).toThrow();
});

test('the real coordinator stops before writing any cards after a worker loses the deployment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'evidence-conflict-'));
    const out = join(dir, 'cards');
    try {
        const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
        const env = {
            FLAG_EVIDENCE_DEPLOY_ID: '51197673772', FLAG_EVIDENCE_DEPLOY_ATTEMPT: '1',
            GITHUB_RUN_ID: '51199641528', GITHUB_RUN_ATTEMPT: '1',
        };
        const entries = Object.entries(FLAG_EVIDENCE).filter(([f]) => FLAGS[f as keyof typeof FLAGS] === 'preview');
        const paths = shardPlan(Object.fromEntries(entries));
        paths.forEach((group: string[], index: number) => {
            const payload = index === 0 ? { conflict: { path: group[0], reason: 'unexpected-build' } }
                : { samples: group.map(path => ({ path, retry: true })) };
            writeFileSync(join(dir, 'shard-' + index + '.json'), JSON.stringify({
                ...identity(commit, env), index, started: Date.now(), ...payload,
            }));
        });
        const blockNetwork = 'data:text/javascript,' + encodeURIComponent("globalThis.fetch = () => { throw Error('unexpected network'); };");
        execFileSync(process.execPath, ['--import', blockNetwork, 'scripts/flag-evidence.mjs', '--out', out], {
            env: { ...process.env, ...env, FLAG_EVIDENCE_SHARDS: dir, FLAG_EVIDENCE_BYPASS: 'test', ADMIN_PASS: '' },
            timeout: 45_000, stdio: 'pipe',
        });
        expect(JSON.parse(readFileSync(join(out, 'superseded.json'), 'utf8'))).toEqual({
            commit, reason: 'unexpected-build', route: paths[0][0], phase: 'lighthouse',
        });
        expect(existsSync(join(out, 'index.json'))).toBe(false);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}, 60_000);

test('rechecks medians against individual failure counts when consuming the shard', () => {
    const reports = parts();
    const row = reports[0].samples[0];
    // Two different failing runs can still yield two passing medians.
    Object.assign(row, { breaches: 2, clsBreaches: 1, lcpBreaches: 1 });
    expect(combineShards(plan, key, reports, 10).measured.get(duke)).toMatchObject(captured[duke]);
    for (const counts of [{ clsBreaches: 2, lcpBreaches: 0 }, { clsBreaches: 0, lcpBreaches: 2 }]) {
        Object.assign(row, counts);
        expect(() => combineShards(plan, key, reports, 10)).toThrow('median contradicts');
    }
    Object.assign(row, { cls: 0.3, clsBreaches: 1, lcpBreaches: 1 });
    expect(() => combineShards(plan, key, reports, 10)).toThrow('median contradicts');
});

test('propagates only bounded failure counts alongside complete medians', () => {
    const reports = parts();
    const row = sample(duke, { ...captured[duke], breaches: 1, secret: 'omit' }, 23000);
    reports[0].samples[0] = row;
    expect(combineShards(plan, key, reports, 10).measured.get(duke))
        .toEqual({ ...captured[duke], breaches: 1, ms: 23000 });
    const local = { ...captured[duke], breaches: 1, clsBreaches: 1, lcpBreaches: null };
    expect(sample(duke, local, 23000)).toMatchObject(local);
    expect(() => sample(duke, { ...local, clsBreaches: 0 }, 23000)).toThrow('Invalid Lighthouse metric counts');
    Object.assign(row, local);
    expect(() => combineShards(plan, key, reports, 10)).toThrow('Invalid Lighthouse metric counts');
    Object.assign(row, { clsBreaches: 1, lcpBreaches: 1 });
    expect(combineShards(plan, key, reports, 10).measured.get(duke))
        .toEqual({ ...captured[duke], breaches: 1, clsBreaches: 1, lcpBreaches: 1, ms: 23000 });
    for (const [clsBreaches, lcpBreaches] of [[1, undefined], [0, 0], [1, 2], [-1, 1], [1, 0.5]]) {
        Object.assign(row, { clsBreaches, lcpBreaches });
        expect(() => combineShards(plan, key, reports, 10)).toThrow('Invalid Lighthouse metric counts');
    }
    for (const breaches of [-1, 1.1, 4, null]) {
        Object.assign(row, { breaches });
        expect(() => combineShards(plan, key, reports, 10)).toThrow('Invalid Lighthouse failure count');
    }
});
