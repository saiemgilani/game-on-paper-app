import { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS } from './resolve';
import type { FlagName } from './registry';
import { subscriptions } from './states/subscriptions';

/** Review metadata only. Runtime visibility and billing remain in the resolver and route policies. */
const conditions = {
    release: 'Compare default-on renders and data reads, then confirm the fallback can be removed.',
    experiment: 'Review the outcome and decide whether to ship or withdraw the experiment.',
    migration: 'Verify parity and resource use before removing the rollback path.',
    operational: 'Keep a switch for incident response. Review separately with the service owner.',
    entitlement: 'Retain access and cache checks. Any replacement requires an access review.',
};
export type FlagKind = keyof typeof conditions;

const operational = new Set([
    'admin-flag-lifecycle', 'admin-access', 'source-switch', 'feedback-inbox', 'admin-accounts', 'csp-enforce', 'data-error-report', 'web-push',
    'game-live-refresh', 'live-score-push', 'queue-purges', 'queue-repacks', 'queue-webhooks',
    'nfl', 'nba', 'wnba', 'mbb', 'wbb', 'live-shared-copy', 'recent-final-copy',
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
    'cfb-player-war', 'cfb-running-value', 'cfb-similar-seasons', 'cfb-player-scores', 'cfb-movers',
    'cfb-position-rooms', 'cfb-transfer-players', 'cfb-yards-projections', 'cfb-season-review', 'cfb-win-path',
    'cfb-plus-fourth-downs', 'cfb-fourth-downs', 'cfb-poll-ratings', 'nfl-fourth-down', 'nfl-ngs', 'nfl-coordinators',
    'cfb-turnover-luck', 'cfb-situational', 'cfb-defense-vs-position', 'cfb-deserved-wins', 'cfb-drive-efficiency',
    'nfl-turnover-luck', 'nfl-situational', 'nfl-defense-vs-position', 'nfl-deserved-wins', 'nfl-drive-efficiency',
    'nba-team-cap-sheet', 'nba-cap-value', 'bball-all-time', 'bball-season-search', 'bball-csv-export',
    'bball-my-teams', 'bball-starred-players', 'bball-daily', 'bball-player-roles', 'bball-similar-players',
    'bball-lineup-builder', 'bball-team-tonight', 'bball-past-ratings', 'bball-trade-builder',
    'bball-lineup-bubbles', 'bball-skill-impact', 'bball-playoff-scorers', 'bball-draft-board',
    'bball-leaderboards-v2', 'bball-bracketology',
]);

function kindOf(name: string): FlagKind {
    if (accessControls.has(name) || Object.hasOwn(subscriptions, name) || BBALL_PLUS_FLAGS.has(name) ||
        BBALL_PRO_FLAGS.has(name) || NFL_PRO_FLAGS.has(name)) return 'entitlement';
    if (operational.has(name)) return 'operational';
    if (migrations.has(name)) return 'migration';
    if (experiments.has(name)) return 'experiment';
    return 'release';
}

export function policyFor(name: string) {
    const kind = kindOf(name);
    return { kind, condition: conditions[kind] };
}
