// Offline reader of normalized synthetic purchase exports, separate from delivery.
const products = new Map(['plus', 'analyst', 'pro'].flatMap(tier =>
    ['annual', 'monthly'].map(period => ['gop_' + tier + '_' + period, tier])));
const invoices = new Set(['program', 'agency', 'portal', 'dossier']);
const positive = n => Number.isSafeInteger(n) && n > 0;

// The control roster comes from the independent fixture issuer before pagination.
export function readJournal(pages, roster, snapshot) {
    const invalid = () => { throw new Error('Invalid synthetic purchase export'); };
    if (!Array.isArray(pages) || !pages.length || !Array.isArray(roster) || !roster.length ||
        typeof snapshot !== 'string' || !/^fixture-[a-f0-9]{32}$/.test(snapshot)) invalid();
    const remaining = new Set(roster);
    if (remaining.size !== roster.length) invalid();
    const rows = new Map();
    for (const [index, page] of pages.entries()) {
        if (page?.snapshot !== snapshot || page.livemode !== false || page.number !== index + 1 ||
            page.has_more !== (index < pages.length - 1) || !Array.isArray(page.data) || !page.data.length) invalid();
        for (const record of page.data) {
            if (!record || typeof record !== 'object' || Array.isArray(record)) invalid();
            const { source, owner, sku, expires, revision, status, parent, scope } = record;
            if (record.livemode !== false || !remaining.delete(source) ||
                typeof source !== 'string' || !/^(card|invoice):fixture-[a-f0-9]{32}:[a-f0-9]{32}$/.test(source) ||
                source.split(':')[1] !== owner || !positive(expires) || expires > 253402300799 ||
                !positive(revision) || !['paid', 'canceled'].includes(status)) invalid();
            const product = source.startsWith('card:') ? products.get(sku) : invoices.has(sku) && sku;
            const seat = ['program', 'agency'].includes(product);
            const addon = ['portal', 'dossier'].includes(product);
            if (!product || (seat ? typeof scope !== 'string' || !/^Synthetic [A-Z]{1,12}$/.test(scope) : scope != null)
                || (addon ? typeof parent !== 'string' : parent != null)) invalid();
            rows.set(source, { source, subject: owner, product, expires, revision, canceled: status === 'canceled',
                ...(seat && { scope }), ...(addon && { parent }) });
        }
    }
    if (remaining.size) invalid();
    for (const row of rows.values()) {
        if (!['portal', 'dossier'].includes(row.product)) continue;
        const seat = rows.get(row.parent);
        if (seat?.subject !== row.subject || !['program', 'agency', 'analyst', 'pro'].includes(seat.product)) invalid();
    }
    return [...rows.values()];
}

// Use a separately captured issuer ledger, never the destination's grants.
// Each source has a complete, contiguous revision history through the cutoff.
export function checkedJournal(pages, control) {
    const reject = () => { throw new Error('Purchase control mismatch'); };
    const { snapshot, cutoff, history, total, changes } = control ?? {};
    if (control?.livemode !== false || !positive(cutoff) || cutoff > 253402300799 ||
        !positive(total) || !positive(changes) || !Array.isArray(history) ||
        history.length !== changes || !Array.isArray(pages) ||
        pages.some(p => p?.cutoff !== cutoff)) reject();
    const latest = new Map();
    // Delivery order is not authoritative. Reject gaps, repeats and time reversals.
    for (const change of history) {
        if (!change || change.livemode !== false || !positive(change.at) || change.at > cutoff ||
            !positive(change.revision) || typeof change.source !== 'string') reject();
    }
    for (const change of [...history].sort((a, b) => a.revision - b.revision)) {
        const previous = latest.get(change.source);
        if (change.revision !== (previous?.revision ?? 0) + 1 ||
            change.at < (previous?.at ?? 0) || previous?.status === 'canceled' ||
            !['paid', 'canceled'].includes(change.status)) reject();
        latest.set(change.source, change);
    }
    if (latest.size !== total) reject();
    const rows = readJournal(pages, [...latest.keys()], snapshot);
    const final = new Map(pages.flatMap(page => page.data.map(r => [r.source, r])));
    for (const change of history) {
        const record = final.get(change.source);
        const plan = sku => change.source.startsWith('card:') ? products.get(sku) : sku;
        if (record.owner !== change.owner || plan(record.sku) !== plan(change.sku) ||
            record.scope !== change.scope || record.parent !== change.parent ||
            !positive(change.expires) || change.expires > 253402300799) reject();
    }
    for (const page of pages) {
        for (const record of page.data) {
            const end = latest.get(record.source);
            for (const field of ['sku', 'owner', 'status', 'revision', 'scope', 'parent', 'expires']) {
                if (end[field] !== record[field]) reject();
            }
        }
    }
    return rows;
}
