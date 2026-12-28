import { writeFileSync } from 'node:fs';
import { servedRoute } from './evidence-coverage.mjs';
import { maxAge } from './evidence-health.mjs';
import { reviewBatches, reviewEntry } from './evidence-review.mjs';

const checks = {
    E1: 'check data coverage and freshness',
    E2: 'verify desktop and mobile preview roots',
    E3: 'inspect route performance and layout shifts',
    E4: 'verify passing tests that turn the feature on',
    E10: 'refresh the card',
};

// Count expected routes even if the previous publication omits a flag.
// Only project counts and known flag names. Never copy unexpected paths,
// response headers or version strings out of an untrusted index.
export function routeCoverage(index, expected, build) {
    const totals = { matched: 0, missing: 0, mixed: 0, different: 0 };
    const affected = [];
    const affectedPages = new Map();
    // Split the missing total by remediation. Older cards may lack the
    // route entirely or may list it without recording a usable version.
    const missing = { card: 0, route: 0, version: 0 };
    for (const [flag, manifest] of Object.entries(expected)) {
        const card = index.flags?.[flag];
        const counts = { matched: 0, missing: 0, mixed: 0, different: 0 };
        for (const path of new Set(manifest.routes)) {
            const listed = Array.isArray(card?.routes) && card.routes.includes(path);
            const reason = listed ? servedRoute(card, path, build) : 'missing';
            if (reason === 'missing') {
                if (!card) missing.card++;
                else if (!listed) missing.route++;
                else missing.version++;
            }
            if (reason !== 'matched') {
                // Fragments share an HTTP response. Preserve the exact per-anchor
                // gate above, and group only the follow-up work by document.
                const documentPath = path.split('#')[0];
                if (!affectedPages.has(documentPath)) affectedPages.set(documentPath, new Set());
                affectedPages.get(documentPath).add(flag);
            }
            counts[reason]++;
            totals[reason]++;
        }
        if (counts.missing || counts.mixed || counts.different) affected.push({ flag, ...counts });
    }
    // A single document can block multiple flags. Group by the local
    // route, but emit only the involved registry keys, never URLs.
    const shared = [...affectedPages.values()].map(flags => [...flags]).filter(flags => flags.length > 1)
        .sort((a, b) => b.length - a.length);
    return { totals, missing, affected, distinctAffectedRoutes: affectedPages.size, shared };
}

// These are proposals for a reviewer, never votes. In particular, a dependency
// scheduled for an earlier batch must actually be on before a dependent ships.
function proposal(row, manifest, card) {
    const reasons = [];
    const blocked = row.prerequisites.filter(dep => dep.state !== 'on');
    if (blocked.length) reasons.push('Enable first: ' + blocked.map(dep => dep.flag).join(', '));
    if (row.gates.length) reasons.push('Verify manual approvals: ' + row.gates.join(', '));
    if (manifest.todo) reasons.push(manifest.todo);
    // Paid rows are intentionally absent from shared screenshots. A passing
    // load or a nominally clean aggregate cannot supply private signoff.
    if (manifest.viewer === 'plus') reasons.push('Verify Plus results privately and check the guest pricing redirect.');
    else if (manifest.privateShots) reasons.push('Review the page privately: its screenshots are withheld.');
    if (manifest.selector === null) reasons.push('Check with the intended account. Preview has no visible root.');
    if (!card) {
        reasons.unshift('Await a verified full publication for this deployment. Check the report’s publication issues.');
        return { recommendation: 'retain', reasons };
    }
    for (const [key, action] of Object.entries(checks)) {
        const grade = card.statuses?.[key];
        if (grade === 'pass' || (key === 'E1' && grade === 'n/a' && !manifest.reads.length)) continue;
        reasons.push(`${key} (${grade ?? 'missing'}): ${action}.`);
    }
    if (card.automated_state !== 'passing') reasons.push('Review the evidence card and screenshot coverage.');
    if (row.flag === 'agent-demo') {
        reasons.unshift('Confirm the unlinked sales tour is no longer needed before retiring its route and flag together. It links to existing free pages.');
        return { recommendation: 'retire', reasons };
    }
    if (reasons.length) return { recommendation: 'retain', reasons };
    return { recommendation: 'release', reasons: ['Checks passed and prerequisites are on. Review screenshots and entitlements before voting.'] };
}

// Only consider grades after verification of the live deployment, index and registry.
// Exclude card prose and URLs from the remote publication. Use the local
// manifest matching the deployed SHA for routes, notes, gates and ownership.
export function releaseReview(live, registry, now, issues) {
    const certified = issues.length === 0;
    const { index, build, attempt, completed, sha } = live;
    const { FLAGS, FLAG_EVIDENCE, flagGroups } = registry;
    const rows = Object.keys(FLAGS).filter(flag => FLAGS[flag] === 'preview')
        .map(flag => reviewEntry(flag, FLAG_EVIDENCE[flag], flagGroups));
    const { reviewBatches: batches, unresolvedPrerequisites } = reviewBatches(rows, flagGroups);
    const totals = { release: 0, retain: 0, retire: 0 };
    const rounds = batches.map(batch => batch.map(row => {
        const manifest = FLAG_EVIDENCE[row.flag];
        const card = certified ? index.flags[row.flag] : null;
        const { recommendation, reasons } = proposal(row, manifest, card);
        totals[recommendation]++;
        return { ...row, recommendation, reasons, viewer: manifest.viewer ?? null, routes: manifest.routes, measuredAt: card?.generated_at ?? null };
    }));
    totals.retain += unresolvedPrerequisites.length;
    return {
        routeCoverage: routeCoverage(index, Object.fromEntries(rows.map(r => [r.flag, FLAG_EVIDENCE[r.flag]])), build),
        certified, issues, build, attempt, deployedAt: new Date(completed).toISOString(), indexBlob: sha,
        checkedAt: new Date(now).toISOString(), fullMeasurement: certified ? index.lastFullProduction.generated_at : null,
        expiresAt: certified ? new Date(Date.parse(index.lastFullProduction.generated_at) + maxAge).toISOString() : null,
        totals, manual: rows.filter(row => row.gates.length).length,
        privateReview: rows.filter(row => FLAG_EVIDENCE[row.flag].viewer === 'plus' || FLAG_EVIDENCE[row.flag].privateShots === true).map(row => row.flag),
        rounds,
        unresolvedPrerequisites: unresolvedPrerequisites.map(flag => ({
            ...rows.find(row => row.flag === flag), decision: null, reason: null,
            recommendation: 'retain', reasons: ['Resolve the prerequisite cycle before review.'],
        })),
    };
}

// Stage in memory. Recheck both remote identities after report construction,
// then write exclusively so even a failed retry cannot overwrite a decision file.
export function saveReleaseReview(output, live, review) {
    const json = JSON.stringify(review, null, 2) + '\n';
    live.verify();
    if (review.certified && !(Date.now() <= Date.parse(review.expiresAt))) {
        throw new Error('Full production evidence expired during verification. Refresh before review.');
    }
    writeFileSync(output, json, { flag: 'wx' });
}
