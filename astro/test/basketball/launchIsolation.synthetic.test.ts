import { describe, expect, it, vi } from 'vitest';
import { FLAGS, type FlagName } from '../../src/features/flags/registry';
import { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, isFeatureEnabled } from '../../src/features/flags/resolve';

// Snapshot of the proposed state changes at aeefacd38. Exercise a private copy
// of the registry, never per-user overrides (which can bypass withholding).
const proposed = [
    'nba', 'wnba', 'mbb', 'wbb',
    'bball-hub', 'bball-hub-tonight', 'bball-hub-trending', 'bball-hub-dashboards',
    'bball-gei', 'bball-share-card', 'bball-share-builder', 'bball-starred-players',
    'bball-scatter-extras', 'bball-best-games', 'bball-daily', 'bball-mini-games',
    'bball-bracketology', 'bball-playoff-picture', 'bball-team-season', 'bball-prediction-log',
    'bball-conferences', 'bball-team-resume', 'bball-possession-breakdown', 'bball-impact',
    'bball-compare', 'bball-shot-profile', 'bball-inside-the-game', 'bball-team-strength',
    'bball-team-compare', 'bball-save-image', 'bball-odds-history', 'bball-methods',
    'bball-player-ranks', 'bball-college-ranks', 'bball-roster-moves', 'bball-team-history',
    'bball-team-range', 'bball-preseason', 'bball-betting-record', 'bball-coach-staff',
    'bball-rotation-minutes', 'bball-skills', 'bball-series-history', 'bball-series',
    'bball-early-events', 'bball-blended-rating', 'bball-ncaa-history', 'bball-bracket-picker',
    'bball-draft-board', 'bball-factor-points', 'bball-depth-ladder', 'bball-schedule-effect',
    'bball-two-for-one', 'bball-game-set', 'bball-game-logs', 'bball-schedule-context',
    'bball-team-trend', 'bball-game-flow', 'bball-pregame-projection', 'bball-pbp-controls',
    'bball-game-leaders', 'bball-game-shooting', 'bball-shift-chart', 'bball-latest-strip',
    'bball-broadcast-delay', 'bball-team-grid', 'bball-situational-box', 'bball-player-box-views',
    'bball-game-info', 'bball-wp-lenses', 'bball-shot-views', 'bball-nba-cup',
    'bball-rolling-movers', 'bball-rank-neighbors', 'bball-coaches', 'bball-college-coaches',
    'bball-leaderboards-v2', 'bball-leaderboards-conference', 'bball-site-pages', 'bball-metric-help',
    'bball-spread-chart', 'bball-report-card', 'bball-timeout-habits', 'bball-player-rank-table',
    'bball-box-splits', 'bball-minutes-box', 'bball-best-stretches', 'bball-college-pros',
    'bball-shot-defense', 'bball-packs',
] as const satisfies readonly FlagName[];

const held = [
    'bball-scatter-conference-medians', 'bball-scatter-full-logos', 'bball-on-off', 'bball-player-on-off',
    'bball-college-impact-scatter', 'bball-impact-scatter', 'gop-plus', 'pro', 'pro-odds',
] as const satisfies readonly FlagName[];

vi.mock('../../src/features/flags/registry', async (original) => {
    const real = await original<typeof import('../../src/features/flags/registry')>();
    return { ...real, FLAGS: { ...real.FLAGS } };
});

describe('four-league launch rehearsal', () => {
    it('starts from preview and does not grant the proposed switches to paid visitors prematurely', () => {
        expect(new Set(proposed).size).toBe(90);
        for (const key of proposed) {
            expect(FLAGS[key], key).toBe('preview');
            expect(isFeatureEnabled(key, { plus: {}, pro: {} }), key).toBe(false);
        }
    });

    it('keeps the paid layer separate while the league gates open', () => {
        const saved = { ...FLAGS };
        try {
            for (const key of proposed) FLAGS[key] = 'on';
            expect(proposed.filter(key => BBALL_PLUS_FLAGS.has(key))).toEqual(['bball-impact']);
            expect(proposed.filter(key => BBALL_PRO_FLAGS.has(key))).toEqual([]);
            for (const key of proposed) {
                expect(isFeatureEnabled(key, {}), key).toBe(key !== 'bball-impact');
                expect(isFeatureEnabled(key, { plus: {} }), key).toBe(true);
            }
            for (const key of held) {
                expect(FLAGS[key], key).toBe('preview');
                for (const viewer of [{}, { plus: {} }, { plus: {}, pro: {} }]) {
                    expect(isFeatureEnabled(key, viewer), key).toBe(false);
                }
            }
        } finally {
            Object.assign(FLAGS, saved);
        }
    });
});
