// The preview is never cached. The public half of a comparison can legitimately
// serve a previous build, so only preview document responses identify the run.
export function deploymentTracker(commit, base, onConflict) {
    const versions = new Map();
    const seen = new Set();
    let conflict = false;
    return {
        observe(route, response) {
            if (!response || response.status() !== 200 || !response.request().isNavigationRequest()) return;
            const url = new URL(response.url());
            if (url.origin !== new URL(base).origin || !/^\/preview(?:\/|$)/.test(url.pathname)) return;
            const header = response.headers()['x-gop-preview-version'];
            const version = /^[a-f0-9]{40}-\d+$/.test(header ?? '') ? header : 'unknown';
            route = route.split('#')[0];
            if (!versions.has(route)) versions.set(route, new Set());
            versions.get(route).add(version);
            seen.add(version);
            if (!conflict && (seen.size > 1 || !version.startsWith(commit + '-'))) {
                conflict = true;
                onConflict({ commit, route, versions: [...seen] });
            }
        },
        forRoutes(routes) {
            return Object.fromEntries(routes.map(r => [r, [...(versions.get(r.split('#')[0]) ?? ['unknown'])]]));
        },
    };
}
