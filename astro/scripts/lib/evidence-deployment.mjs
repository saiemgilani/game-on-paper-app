import { ownerRoute } from './flag-evidence-checks.mjs';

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

// Recheck immediately before every publication attempt. A second deploy of
// the same SHA gets its own run ID and supersedes the earlier build too.
export function currentDeployment(index, latest) {
    if (index.method === 'local-build') return true;
    const cards = Object.values(index.flags);
    return index.method === 'production-preview' && cards.length > 0 && cards.every(card => servesBuild(card, latest));
}

function servesBuild(card, build) {
    return Array.isArray(card?.routes) && card.routes.length > 0 && card.routes.every(route => {
        const versions = card.servedVersions?.[route];
        return Array.isArray(versions) && versions.length === 1 && versions[0] === build;
    });
}

// The top level describes the last writer, which can be a partial refresh.
// Compare each card to the checked-out manifest. A live game can add a route.
export function publicationProblems(index, build, expected) {
    const commit = build.split('-')[0];
    const problems = [];
    if (index.commit !== commit || index.method !== 'production-preview') problems.push('index');
    const flags = index.flags ?? {};
    for (const [name, manifest] of Object.entries(expected)) {
        const card = flags[name];
        if (!card || card.method !== 'production-preview' || card.commit !== commit
            || card.manifestDigest !== manifest.manifestDigest || !servesBuild(card, build)
            || !manifest.routes.every(route => card.routes.includes(route))) problems.push(name);
    }
    return problems.concat(Object.keys(flags).filter(name => !Object.hasOwn(expected, name)));
}
