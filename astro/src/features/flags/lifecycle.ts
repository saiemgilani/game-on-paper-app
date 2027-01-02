import { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS } from './resolve';
import type { FlagName } from './registry';
import { subscriptions } from './states/subscriptions';

/** Review metadata only. Runtime visibility and billing remain in the resolver and route policies. */
const conditions = {
    unclassified: 'Assign a lifecycle policy before considering retirement.',
    release: 'Compare default-on renders and data reads, then confirm the fallback can be removed.',
    experiment: 'Review the outcome and decide whether to ship or withdraw the experiment.',
    migration: 'Verify parity and resource use before removing the rollback path.',
    operational: 'Keep a switch for incident response. Review separately with the service owner.',
    entitlement: 'Retain access and cache checks. Any replacement requires an access review.',
};
export type FlagKind = keyof typeof conditions;

const operational = new Set([
    'admin-flag-lifecycle', 'admin-dataset-impact', 'admin-access', 'source-switch', 'feedback-inbox', 'admin-accounts', 'csp-enforce', 'data-error-report', 'web-push',
    'game-live-refresh', 'live-score-push', 'queue-purges', 'queue-repacks', 'queue-webhooks',
    'nfl', 'nba', 'wnba', 'mbb', 'wbb', 'nhl', 'live-shared-copy', 'recent-final-copy',
]);
const migrations = new Set(['lean-game-css', 'lean-game-html', 'lean-site-css', 'static-wp-line']);
const experiments = new Set(['agent-demo', 'season-finder-ai-read']);

// These switches participate in page-level or nested access decisions in
// plus.ts, middleware or components. A mixed page can still have free views.
// Keep the identifiers checked against the registry and review these alongside
// access changes. This list never determines who can see the page.
const accessControls: ReadonlySet<string> = new Set<FlagName>([
    'game-finder', 'team-season-finder', 'season-finder-v2', 'stat-search', 'all-time-leaderboards',
    'usage-leaderboard', 'team-leaders', 'special-teams-leaders', 'coach-all-time', 'rankings-analytics',
    'chart-builder-v2', 'chart-builder-players', 'form', 'football-game-watch', 'player-pass-direction',
    'cfb-player-war', 'nfl-player-war', 'cfb-running-value', 'cfb-similar-seasons', 'cfb-player-scores', 'cfb-movers',
    'cfb-position-rooms', 'cfb-transfer-players', 'cfb-yards-projections', 'cfb-season-review', 'cfb-win-path',
    'cfb-plus-fourth-downs', 'cfb-fourth-downs', 'cfb-poll-ratings', 'nfl-fourth-down', 'nfl-ngs', 'nfl-coordinators',
    'cfb-turnover-luck', 'cfb-situational', 'cfb-defense-vs-position', 'cfb-deserved-wins', 'cfb-drive-efficiency',
    'nfl-turnover-luck', 'nfl-situational', 'nfl-defense-vs-position', 'nfl-deserved-wins', 'nfl-drive-efficiency',
    'nba-team-cap-sheet', 'nba-cap-value', 'bball-all-time', 'bball-season-search', 'bball-csv-export',
    'bball-my-teams', 'bball-starred-players', 'bball-daily', 'bball-player-roles', 'bball-similar-players',
    'bball-lineup-builder', 'bball-team-tonight', 'bball-past-ratings', 'bball-trade-builder',
    'bball-lineup-axes', 'bball-lineup-bubbles', 'bball-skill-impact', 'bball-playoff-scorers', 'bball-draft-board',
    'bball-leaderboards-v2', 'bball-bracketology',
]);

// Explicit opt-in. A new name never enters the retirement queue by default.
const releases: ReadonlySet<string> = new Set<FlagName>([
    'about-page', 'ball-spot-strip', 'bball-best-games', 'bball-best-stretches', 'bball-betting-record',
    'bball-blended-rating', 'bball-box-splits', 'bball-bracket-picker', 'bball-broadcast-delay', 'bball-career-arcs', 'bball-career-chart',
    'bball-coach-staff', 'bball-coaches', 'bball-college-coaches', 'bball-college-pros', 'bball-college-ranks', 'bball-compare',
    'bball-conferences', 'bball-depth-ladder', 'bball-depth-ladder-college', 'bball-early-events', 'bball-factor-points', 'bball-game-flow',
    'bball-game-info', 'bball-game-leaders', 'bball-game-logs', 'bball-game-set', 'bball-game-shooting', 'bball-game-stretch',
    'bball-garbage-time', 'bball-gei', 'bball-hub', 'bball-hub-dashboards', 'bball-hub-tonight', 'bball-hub-trending',
    'bball-impact-factors', 'bball-inside-the-game', 'bball-latest-strip', 'bball-leaderboards-conference',
    'bball-lineup-grid', 'bball-lineup-sizes', 'bball-lineup-sum', 'bball-live-lineups', 'bball-matchup-projection', 'bball-methods', 'bball-metric-help', 'bball-mini-games',
    'bball-minutes-box', 'bball-most-needed', 'bball-multi-year-impact', 'bball-nba-cup', 'bball-networks', 'bball-neutral-results', 'bball-ncaa-history', 'bball-odds-history', 'bball-packs',
    'bball-pbp-controls', 'bball-player-box-views', 'bball-player-rank-table', 'bball-player-ranks',
    'bball-playoff-picture', 'bball-possession-breakdown', 'bball-prediction-log', 'bball-pregame-projection',
    'bball-preseason', 'bball-rank-neighbors', 'bball-report-card', 'bball-rolling-movers', 'bball-roster-moves', 'bball-rotation-minutes',
    'bball-save-image', 'bball-scatter-conference-medians', 'bball-scatter-extras', 'bball-scatter-full-logos',
    'bball-schedule-context', 'bball-schedule-effect', 'bball-season-wall', 'bball-series', 'bball-series-history', 'bball-share-builder',
    'bball-share-card', 'bball-shift-chart', 'bball-shot-defense', 'bball-shot-profile', 'bball-shot-views',
    'bball-site-pages', 'bball-situational-box', 'bball-skills', 'bball-spread-chart', 'bball-team-compare',
    'bball-team-grid', 'bball-team-history', 'bball-team-range', 'bball-team-resume', 'bball-team-season',
    'bball-team-strength', 'bball-team-trend', 'bball-timeout-habits', 'bball-two-for-one', 'bball-wall-group', 'bball-win-profile',
    'bball-wp-lenses', 'cfb-adjusted-breakdowns', 'cfb-all-conference', 'cfb-all-time-roster', 'cfb-availability',
    'cfb-award-ballot', 'cfb-best-deserving', 'cfb-best-deserving-cards', 'cfb-betting-record', 'cfb-bowl-eligibility',
    'cfb-bracket-picker', 'cfb-breakdowns-raw', 'cfb-coach-compare', 'cfb-coach-hot-seat', 'cfb-coach-recent', 'cfb-coach-records',
    'cfb-coach-wins', 'cfb-conference-compare', 'cfb-conference-history', 'cfb-conference-hub',
    'cfb-conference-ladder', 'cfb-daily-games', 'cfb-depth-chart', 'cfb-draft-pipeline', 'cfb-field-matchup',
    'cfb-follow-conferences', 'cfb-freshman-classes', 'cfb-game-records', 'cfb-high-schools', 'cfb-hometowns',
    'cfb-honors', 'cfb-line-board', 'cfb-luck', 'cfb-matchup-builder-v2', 'cfb-milestones', 'cfb-movers-cards',
    'cfb-player-careers', 'cfb-player-lists', 'cfb-player-schedule-adjustment', 'cfb-playoff-formats',
    'cfb-playoff-history', 'cfb-portal-team', 'cfb-portal-totals', 'cfb-portal-unlisted', 'cfb-projected-schedule',
    'cfb-rank-builder', 'cfb-rating-trajectory', 'cfb-ratings-shelf', 'cfb-realignment', 'cfb-rivalries',
    'cfb-role-changes', 'cfb-roster-board', 'cfb-roster-continuity', 'cfb-schedule-effect', 'cfb-schedule-strength',
    'cfb-schedule-swap', 'cfb-special-teams-phase', 'cfb-stadiums', 'cfb-stay-or-go', 'cfb-talent-results',
    'cfb-team-pulse', 'cfb-team-styles', 'cfb-territory', 'cfb-title-paths', 'cfb-transfer-classes', 'cfb-travel',
    'cfb-unit-battles', 'cfb-win-totals', 'cfb-wp-naive-lens', 'champions', 'championship-gold-contrast',
    'chart-embeds', 'chart-presets', 'coach-situations', 'coach-sort-dir', 'coaches', 'compact-view', 'data-checks',
    'data-status', 'decision-in-team-stats', 'decision-near-ties', 'decision-summary', 'defender-play-credits',
    'deserved-wins-sort', 'disagreed-results', 'final-score-first', 'five-factors', 'football-best-games',
    'football-count-grouping', 'football-kneel-out', 'football-tv-grid', 'football-weekly-tendencies', 'game-broadcast-delay', 'game-colours',
    'game-drive-filters', 'game-drive-summary', 'game-phone-layout', 'game-set-filter',
    'game-span-filter', 'game-story', 'game-story-box-line', 'game-story-no-repeats', 'game-story-partial',
    'game-swipe-tabs', 'game-updated-stamp', 'glossary-filter', 'glossary-term-pages', 'guides', 'hide-columns',
    'hide-columns-more', 'image-fallback', 'leaderboard-class-filter', 'leaderboard-conference-filter',
    'leaderboard-consistency', 'leaderboards-v2', 'league-multiples', 'legal-pages', 'matchup-notes-below',
    'method-notes', 'metric-help', 'metric-help-above', 'metric-pages', 'metric-registry', 'nfl-disagreed-results',
    'nfl-leaderboard-consistency', 'nfl-leaderboard-division-filter', 'nfl-live-cpoe', 'nfl-metric-help',
    'nfl-pass-direction', 'nfl-playoff-borders', 'nfl-playoff-picture', 'nfl-pregame-projection',
    'nfl-projected-schedule', 'nfl-rating-trajectory', 'nfl-schedule-effect', 'nfl-slate-sorts',
    'nfl-special-teams-phase', 'nfl-target-depth', 'nfl-team-breakdowns', 'nfl-team-colors', 'nfl-team-tendencies',
    'nfl-weekly-leaders', 'nfl-wp-naive-lens', 'non-garbage-stats', 'official-team-box', 'panel-toggle-all',
    'penalty-breakdown', 'player-box-columns', 'player-compare', 'player-pages', 'player-profile-tiles',
    'player-quarter-filter', 'playoff-projection', 'prediction-expected-wins', 'prediction-tracker', 'pregame-models', 'pregame-talent',
    'print-export', 'pwa', 'quarter-epa', 'quarter-heat-matrix', 'rank-neighbors', 'scoreboard-card-link',
    'scoreboard-compact', 'scoreboard-full-names', 'scoreboard-pins', 'season-finder-answers', 'season-finder-ask',
    'season-target-tree', 'share-card', 'similar-team-seasons', 'easy-read', 'site-menu', 'site-search', 'slate-sorts', 'special-teams-board',
    'spice-cues', 'target-tree', 'target-tree-epa', 'target-tree-epa-nfl', 'task-navigation', 'team-compare', 'team-epa-timeline',
    'team-history', 'team-hub', 'team-pass-direction', 'team-season-bands', 'team-series',
    'team-splits', 'vs-opponent', 'weekly-leaders',
]);

function kindOf(name: string): FlagKind {
    if (accessControls.has(name) || Object.hasOwn(subscriptions, name) || BBALL_PLUS_FLAGS.has(name) ||
        BBALL_PRO_FLAGS.has(name) || NFL_PRO_FLAGS.has(name)) return 'entitlement';
    if (operational.has(name)) return 'operational';
    if (migrations.has(name)) return 'migration';
    if (experiments.has(name)) return 'experiment';
    return releases.has(name) ? 'release' : 'unclassified';
}

export function policyFor(name: string) {
    const kind = kindOf(name);
    return { kind, condition: conditions[kind] };
}
