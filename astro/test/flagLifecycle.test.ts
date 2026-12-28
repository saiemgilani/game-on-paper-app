import { expect, test } from 'vitest';
import { lifecycleReport } from '../scripts/lib/flag-lifecycle.mjs';

// Selected rows of the full-history audit at b63308cae.
const game = {
    name: 'game-links', owner: 'football', state: 'on', stateSince: '2026-10-29',
    resolverGate: null, references: 1, review: ['review fallback paths'], errors: [],
};

test('only full history can identify older shared releases for a joint review', () => {
    const first = { ...game, name: 'five-factors', kind: 'release', ageDays: 60,
        consumers: ['src/components/routes/SeasonTeamRoute.astro', 'src/routes/seasonTeam.ts'] };
    const audit = { unknown: [], rows: [first] };
    expect(lifecycleReport({ ...audit, shallow: true })).not.toContain('Shared releases');
    expect(lifecycleReport({ ...audit, shallow: false })).toContain('src/routes/seasonTeam.ts');
    expect(lifecycleReport({ ...audit, shallow: false, rows: [{ ...first, ageDays: 29 }] })).not.toContain('Shared releases');
});

test('a small fallback and a gated feature have distinct review actions', () => {
    const paid = { ...game, name: 'wnba-current-impact', owner: 'basketball', stateSince: '2026-12-13', references: 8, resolverGate: 'plus' };
    const report = lifecycleReport({ shallow: false, unknown: [], rows: [game, paid] });
    expect(report).toContain('| football | 1 | 0 | 0 | 0 |');
    expect(report).toContain('| basketball | 1 | 0 | 0 | 1 |');
    expect(report).toContain('game-links | on | 2026-10-29 | — | 1 | inspect fallback');
    expect(report).toContain('plus | 8 | retain entitlement checks');
    expect(lifecycleReport({ shallow: false, unknown: [], rows: [{ ...paid, references: 1 }] })).not.toContain('inspect fallback');
    expect(report.match(/inspect fallback/g)).toHaveLength(1);
});

test('report incomplete history, unknown names and registry errors even outside the fallback shortlist', () => {
    const report = lifecycleReport({ shallow: true, unknown: [game.name], rows: [
        { ...game, state: 'preview', references: 0, stateSince: null, errors: ['evidence mismatch'] },
        { ...game, state: 'preview', review: ['preview for at least 90 days'] },
    ] });
    for (const note of ['Shallow history', 'Unknown keys needing review — game-links', 'check history',
        'verify dynamic use', 'evidence mismatch', 'review preview age']) expect(report).toContain(note);
    expect(report).not.toContain('inspect fallback');
});
