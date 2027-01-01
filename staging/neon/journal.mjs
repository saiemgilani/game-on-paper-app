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
