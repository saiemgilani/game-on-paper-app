// Inspect a source only against a stable serving catalog. A publisher may
// replace the usage control even if the target stays absent in both reads.
export async function nflListing(get, key, probe) {
    async function catalog() {
        try {
            const response = await get('meta');
            const tables = response?.body?.datasets;
            const control = tables?.['nfl.usage_players'];
            const valid = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value));
            if (response?.status !== 200 || !valid(control)) return null;
            if (!Object.hasOwn(tables, key)) return { control, target: null };
            return valid(tables[key]) ? { control, target: tables[key] } : null;
        } catch { return null; }
    }
    const before = await catalog();
    const sample = await probe();
    const after = await catalog();
    const listing = !before || !after ? 'unknown'
        : before.control !== after.control || before.target !== after.target ? 'changed'
        : before.target === null ? 'unlisted' : 'listed';
    // An unlisted target or a changing catalog cannot establish readiness.
    const state = listing === 'changed' || (sample.state === 'present' && listing !== 'listed')
        ? 'unavailable' : sample.state;
    return { ...sample, listing, state };
}
