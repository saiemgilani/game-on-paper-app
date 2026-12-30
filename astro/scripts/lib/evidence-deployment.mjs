import { evidenceTime, validIndexedVerdict } from './evidence-verdict.mjs';
import { matchesEvidenceRoutes } from './evidence-route-match.mjs';
import { ownerRoute } from './flag-evidence-checks.mjs';
import { servesBuild } from './evidence-coverage.mjs';
export { currentDeployment } from './evidence-coverage.mjs';

// The preview is never cached. The public half of a comparison can legitimately
// serve a previous build, so only preview document responses identify the run.
export function deploymentTracker(commit, base, onConflict, deployId = '') {
    const versions = new Map();
    const seen = new Set();
    let conflict = false;
    function superseded(route, reason, phase) {
        if (conflict) return;
        conflict = true;
        onConflict({ commit, route, versions: [...seen], reason, phase });
    }
    return {
        get conflicted() { return conflict; },
        observe(route, response, phase = 'page') {
            if (!response || !response.request().isNavigationRequest()) return;
            const url = new URL(response.url());
            // Lighthouse 12 opens this internal page between navigations.
            // It contributes no version. A real preview document is still required.
            if (phase === 'lighthouse' && url.href === 'chrome://terms/') return;
            const sameOrigin = url.origin === new URL(base).origin;
            if (!sameOrigin || !/^\/preview(?:\/|$)/.test(url.pathname)) {
                // Only the admin guard intentionally leaves preview. Never
                // count a rejected preview cookie's public page as evidence.
                if (response.status() === 200 && !(sameOrigin && ownerRoute(route) && url.pathname === '/admin/login')) {
                    superseded(route, 'left-preview', phase);
                }
                return;
            }
            const header = response.headers()['x-gop-preview-version'];
            // Ignore intermediaries (e.g. Cloudflare's 403) with no origin
            // header. A route with no attributable response fails closed below.
            if (!header && response.status() !== 200) return;
            const version = /^[a-f0-9]{40}-\d+$/.test(header ?? '') ? header : 'unknown';
            route = route.split('#')[0];
            if (!versions.has(route)) versions.set(route, new Set());
            versions.get(route).add(version);
            seen.add(version);
            // A second successful deployment can serve the same source revision.
            if (seen.size > 1 || !version.startsWith(commit + '-') || (deployId && version !== commit + '-' + deployId)) {
                superseded(route, version === 'unknown' ? 'unverified-version' : 'unexpected-build', phase);
            }
        },
        forRoutes(routes) {
            for (const route of routes) {
                if (!versions.has(route.split('#')[0])) superseded(route, 'no-preview-response', 'page');
            }
            return Object.fromEntries(routes.map(r => [r, [...(versions.get(r.split('#')[0]) ?? ['unknown'])]]));
        },
    };
}

// The top level describes the last writer, which can be a partial refresh.
// Compare each card to the checked-out manifest. A live game can add a route.
export function publicationProblems(index, build, expected) {
    return publicationAudit(index, build, expected).problems;
}

// One card can require more than one repair. Keep the local flag names in
// each group, never copy arbitrary keys or URLs from the published index.
export function publicationAudit(index, build, expected, completed = 0, now = Date.now()) {
    // A failure can be valid evidence. Keep it separate from the problems
    // that prevent matching the cards to the serving deployment.
    const failures = { measured: [], unverified: [] };
    // Partial publications can retain older cards. A newer card than the
    // index itself cannot belong to the advertised publication.
    const published = evidenceTime(index.generated_at);
    const commit = build.split('-')[0];
    const problems = [];
    if (index.commit !== commit || index.method !== 'production-preview') problems.push('index');
    const flags = index.flags ?? {};
    const groups = { missing: [], wrongSource: [], otherCommit: [], changedManifest: [], routes: [], servedBuild: [], invalidVerdict: [] };
    for (const [name, manifest] of Object.entries(expected)) {
        const card = flags[name];
        if (!card) {
            groups.missing.push(name);
            problems.push(name);
            continue;
        }
        const invalid = [];
        if (card.method !== 'production-preview') invalid.push('wrongSource');
        if (card.commit !== commit) invalid.push('otherCommit');
        if (card.manifestDigest !== manifest.manifestDigest) invalid.push('changedManifest');
        if (!matchesEvidenceRoutes(name, card.routes, manifest.routes)) invalid.push('routes');
        const time = evidenceTime(card.generated_at);
        // A partial refresh may include older cards, never newer ones.
        if (!validIndexedVerdict(card) || (index.generated_at !== undefined && !(time <= published))
            || (completed > 0 && !(completed <= time && published <= now))) {
            invalid.push('invalidVerdict');
        }
        if (!servesBuild(card, build)) invalid.push('servedBuild');
        if (card.automated_state === 'failing') {
            const measured = !invalid.length && completed > 0 && time >= completed && time <= published && published <= now;
            failures[measured ? 'measured' : 'unverified'].push(name);
        }
        for (const reason of invalid) groups[reason].push(name);
        if (invalid.length) problems.push(name);
    }
    const unexpected = Object.keys(flags).filter(name => !Object.hasOwn(expected, name)).length;
    if (unexpected) problems.push('unexpected cards: ' + unexpected);
    return { problems, groups, unexpected, failures };
}
