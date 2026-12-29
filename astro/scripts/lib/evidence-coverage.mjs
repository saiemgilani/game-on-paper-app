// Recheck immediately before every publication attempt. A second deploy of
// the same SHA gets its own run ID and supersedes the earlier build too.
export function currentDeployment(index, latest) {
    if (index.method === 'local-build') return true;
    const cards = Object.values(index.flags ?? {});
    return index.method === 'production-preview' && cards.length > 0 && cards.every(card => servesBuild(card, latest));
}

// Use the same route verdict for the publication gate and its diagnostic.
export function servedRoute(card, route, build) {
    const versions = card?.servedVersions?.[route];
    if (!Array.isArray(versions) || !versions.length) return 'missing';
    if (versions.length > 1) return 'mixed';
    if (typeof versions[0] !== 'string' || !versions[0]) return 'missing';
    return versions[0] === build ? 'matched' : 'different';
}

export function servesBuild(card, build) {
    // A leftover observation outside the route list can hide an earlier
    // deployment, even when every listed control points to the current one.
    return Array.isArray(card?.routes) && card.routes.length > 0 &&
        Object.keys(card.servedVersions ?? {}).length === card.routes.length &&
        new Set(card.routes).size === card.routes.length &&
        card.routes.every(route => servedRoute(card, route, build) === 'matched');
}

// The index and an individual card are cached separately. Mail and
// promotion must agree even when a deploy reuses the same commit.
export function sameProductionBuild(entry, card) {
    const routes = entry.routes;
    if (!Array.isArray(routes) || !routes.length || routes.some(route => typeof route !== 'string' || !route)
        || JSON.stringify(routes) !== JSON.stringify(card.manifest?.routes)) return false;
    const build = entry.servedVersions?.[routes[0]]?.[0];
    if (card.method !== 'production-preview' || entry.method !== card.method || typeof card.commit !== 'string'
        || entry.commit !== card.commit || typeof build !== 'string'
        || !/^[a-f0-9]{40}-[0-9]+$/.test(build) || !build.startsWith(card.commit + '-')) return false;
    return servesBuild(entry, build) && servesBuild({ routes, servedVersions: card.servedVersions }, build);
}

// Retain only current preview cards. A retired flag may still have a
// historical folder, but is no longer advertised in the published registry.
export function mergePreviewIndex(old, run) {
    const flags = { ...old.flags, ...run.flags };
    const current = new Set(run.previewFlags);
    return { ...run, flags: Object.fromEntries(Object.entries(flags).filter(([key]) => current.has(key))) };
}

// Compare the exact staged index with this run, including a partial refresh.
// Earlier cards may legitimately have a different commit after a partial run.
export function coverage(index, run, commit, partial = false) {
    if (partial && !Object.keys(run.flags).length) throw new Error('No preview flags selected');
    if (!Array.isArray(run.previewFlags) || run.commit !== commit || index.commit !== commit) {
        throw new Error('Evidence registry or checkout revision does not match this run');
    }
    const missing = run.previewFlags.filter(name => !index.flags?.[name]);
    const mismatched = Object.keys(run.flags).filter(name => {
        const card = index.flags?.[name];
        return card?.commit !== commit || !card.manifestDigest
            || card.manifestDigest !== run.flags[name].manifestDigest
            || card.verdict_digest !== run.flags[name].verdict_digest
            || card.generated_at !== run.flags[name].generated_at;
    });
    const current = new Set(run.previewFlags);
    mismatched.push(...Object.keys(index.flags ?? {}).filter(name => !current.has(name)));
    return { missing, mismatched };
}
