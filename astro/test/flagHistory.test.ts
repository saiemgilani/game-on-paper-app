import { expect, test } from 'vitest';
import { scanChanges } from '../scripts/lib/flag-history.mjs';
import { timingSummary } from '../scripts/lib/evidence-timing.mjs';
import { latestBuild, requireServedBuild } from '../scripts/lib/live-publication.mjs';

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

test('deployment completion takes precedence over run id', () => {
    const head_sha = 'a'.repeat(40);
    const runs = [{ head_sha, id: 8, updated_at: '2026-12-01T00:00:00Z' },
        { head_sha, id: 2, updated_at: '2026-12-02T00:00:00Z' }];
    expect(latestBuild(runs.map(r => JSON.stringify(r)).join('\n'))).toBe(head_sha + '-2');
    expect(() => latestBuild('')).toThrow();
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
