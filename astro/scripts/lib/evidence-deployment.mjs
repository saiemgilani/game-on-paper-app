import { ownerRoute } from './flag-evidence-checks.mjs';

// The preview is never cached. The public half of a comparison can legitimately
// serve a previous build, so only preview document responses identify the run.
export function deploymentTracker(commit, base, onConflict) {
    const versions = new Map();
    const seen = new Set();
    let conflict = false;
    function superseded(route) {
        if (conflict) return;
        conflict = true;
        onConflict({ commit, route, versions: [...seen] });
    }
    return {
        get conflicted() { return conflict; },
        observe(route, response) {
            if (!response || !response.request().isNavigationRequest()) return;
            const url = new URL(response.url());
            const sameOrigin = url.origin === new URL(base).origin;
            if (!sameOrigin || !/^\/preview(?:\/|$)/.test(url.pathname)) {
                // Only the admin guard intentionally leaves preview. Never
                // count a rejected preview cookie's public page as evidence.
                if (response.status() === 200 && !(sameOrigin && ownerRoute(route) && url.pathname === '/admin/login')) {
                    superseded(route);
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
            if (seen.size > 1 || !version.startsWith(commit + '-')) superseded(route);
        },
        forRoutes(routes) {
            for (const route of routes) {
                if (!versions.has(route.split('#')[0])) superseded(route);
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
    return index.method === 'production-preview' && cards.length > 0 && cards.every(card =>
        card.routes?.length && card.routes.every(route => {
            const versions = card.servedVersions?.[route];
            return Array.isArray(versions) && versions.length === 1 && versions[0] === latest;
        }));
}
