// Compare the exact staged index with this run, including a partial refresh.
// Earlier cards may legitimately have a different commit after a partial run.
export function coverage(index, run, commit) {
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
    return { missing, mismatched };
}
