// Owner-only evidence. This file deliberately has no ingestion or network path.
// Only public-safe build identifiers and timestamps belong here. No logs or links.
// Keys in datasetReceipts.json are canonical table IDs. Each stage supplies its
// own ISO UTC checkedAt and expiresAt, and a common build revision.
import ledger from './datasetReceipts.json';

export const stages = ['asset', 'database', 'api', 'cache'] as const;
type Stage = typeof stages[number];
type Receipt = { revision: string; checkedAt: string; expiresAt: string };
type Records = Record<string, Partial<Record<Stage, Receipt>>>;

function utc(value: string) {
    const ms = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

export function receipts(id: string, now = Date.now(), records: Records = ledger) {
    const entry = records[id];
    const checks = stages.map(stage => {
        const r = entry?.[stage];
        if (!r || typeof r.revision !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(r.revision)) return { stage, status: 'Unknown' };
        const checked = utc(r.checkedAt);
        const expires = utc(r.expiresAt);
        if (!(checked <= now && checked < expires)) return { stage, status: 'Unknown' };
        return { stage, status: expires <= now ? 'Stale' : 'Current', revision: r.revision, checkedAt: r.checkedAt, expiresAt: r.expiresAt };
    });
    const revisions = new Set(checks.flatMap(c => c.revision ? [c.revision] : []));
    const status = revisions.size > 1 ? 'Different revisions' : checks.some(c => c.status === 'Stale') ? 'Stale'
        : checks.every(c => c.status === 'Current') ? 'Current' : 'Unknown';
    return { checks, status };
}
