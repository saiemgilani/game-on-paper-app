import { expect, test } from 'vitest';
import { rolloutReport } from '../scripts/lib/rollout-report.mjs';
import cut from './fixtures/rollout-nfl-2026.json';

test('reports the observed deployment and the 224-game cut without upstream details', () => {
    const { build, rows, credits } = cut;
    const report = rolloutReport(build, {}, rows, credits);
    expect(report.evidence?.stale).toBe(true);
    expect(report.completedGames).toBe(224);
    expect(report.credits).toMatchObject({ extra: 388, missing: 0, changed: 341, missingGames: 1 });
    const partial = rolloutReport(build, null, rows, credits);
    expect(partial.evidence).toBeNull();
    expect(partial.releases).toEqual(report.releases);
    expect(report.creditCheck).toBe('investigate');
    expect(report.releases).toHaveLength(11);
    expect(report.releases).toContainEqual(expect.objectContaining({
        table: 'usage_players', extra: 388, changed: 349, parity: false,
    }));
    expect(JSON.stringify(report)).not.toContain(credits.reason);
    expect(() => rolloutReport(build, {}, rows.slice(1), credits)).toThrow();
    expect(() => rolloutReport(build, {}, [...rows.slice(1), rows[1]], credits)).toThrow();
    expect(() => rolloutReport(build, {}, rows, { ...credits, read: 'nfl/usage_players?season=2025' })).toThrow();
    expect(() => rolloutReport('main', {}, rows, credits)).toThrow();
});
