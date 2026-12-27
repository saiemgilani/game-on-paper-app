import { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS } from './resolve';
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
    'admin-flag-lifecycle', 'admin-access', 'admin-accounts', 'csp-enforce', 'data-error-report', 'web-push',
    'game-live-refresh', 'live-score-push', 'queue-purges', 'queue-repacks', 'queue-webhooks',
    'nfl', 'nba', 'wnba', 'mbb', 'wbb', 'live-shared-copy', 'recent-final-copy',
]);
const migrations = new Set(['lean-game-css', 'lean-game-html', 'lean-site-css', 'static-wp-line']);
const experiments = new Set(['agent-demo', 'season-finder-ai-read']);

function kindOf(name: string): FlagKind {
    if (Object.hasOwn(subscriptions, name) || BBALL_PLUS_FLAGS.has(name) ||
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
