import { isDeepStrictEqual } from 'node:util';

// The staged detail and registry are separate files. Check the actual
// displayed grades and observed routes even if the digest was copied intact.
export function matchesDetails(name, entry, card, measured) {
    return isDeepStrictEqual(card, measured) && card?.flag === name && card.commit === entry.commit && card.generated_at === entry.generated_at
        && card.method === entry.method && card.verdict_digest === entry.verdict_digest
        && card.automated_state === entry.automated_state
        && isDeepStrictEqual(card.manifest?.routes, entry.routes)
        && isDeepStrictEqual(card.servedVersions, entry.servedVersions)
        && Object.entries(entry.statuses).every(([id, status]) => (card.checks?.[id]?.status ?? null) === status);
}

// Compare the exact staged index with this run, including a partial refresh.
// Earlier cards may legitimately have a different commit after a partial run.
export function coverage(index, run, commit, partial = false) {
    if (partial && !Object.keys(run.flags).length) throw new Error('No preview flags selected');
    if (!Array.isArray(run.previewFlags) || run.commit !== commit || index.commit !== commit) {
        throw new Error('Evidence registry or checkout revision does not match this run');
    }
    const current = new Set(run.previewFlags);
    if (current.size !== run.previewFlags.length ||
        run.previewFlags.some(name => typeof name !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/.test(name)) ||
        !isDeepStrictEqual(index.previewFlags, run.previewFlags) ||
        Object.keys(run.flags).some(name => !current.has(name))) {
        throw new Error('Invalid preview registry or selection');
    }
    if (index.method !== run.method || index.generated_at !== run.generated_at || index.base !== run.base) {
        throw new Error('Evidence index metadata does not match this run');
    }
    const missing = run.previewFlags.filter(name => !Object.hasOwn(index.flags ?? {}, name) || !index.flags[name]);
    const mismatched = Object.keys(run.flags).filter(name => {
        const card = index.flags?.[name];
        return card?.commit !== commit || !card.manifestDigest
            || !isDeepStrictEqual(card, run.flags[name]);
    });
    // A retained card can fill a gap only in a partial measurement.
    if (!partial) {
        mismatched.push(...run.previewFlags.filter(name => !Object.hasOwn(run.flags, name) && !missing.includes(name)));
    }
    mismatched.push(...Object.keys(index.flags ?? {}).filter(name => !current.has(name)));
    return { missing, mismatched };
}
