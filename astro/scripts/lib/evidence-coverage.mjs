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
