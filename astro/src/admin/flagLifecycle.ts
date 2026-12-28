import { policyFor } from '../features/flags/lifecycle';
import { flagGroups, FLAGS } from '../features/flags/registry';

interface Observation {
    name: string;
    owner: string;
    consumers: string[];
    consumerCount: number;
    state: string;
    kind: string;
    stateSince: string | null;
    references: number;
    blockers: string[];
    eligible: boolean;
    ageDays: number | null;
}

interface Snapshot {
    observed: string;
    rows: Observation[];
    retired: { name: string; retired: string; sha: string }[];
}

// Optional server-side build input. Local previews and builds without a complete
// Git history can still describe every switch, but never claim readiness.
const files = import.meta.glob<Snapshot>('../data/flag-lifecycle.json', { eager: true, import: 'default' });
const snapshot = Object.values(files)[0];

const dayMs = 86_400_000;
function day(date: string | null) {
    if (!date || !/^\d{4}-\d\d-\d\d$/.test(date)) return NaN;
    const time = Date.parse(date);
    return Number.isFinite(time) && new Date(time).toISOString().startsWith(date) ? time / dayMs : NaN;
}

function review(audit: Observation | undefined, observed: string | undefined, fresh: boolean) {
    if (audit?.state !== 'on' || audit.kind !== 'release') return;
    if (!fresh) return 'Refresh audit';
    if (!observed || audit.ageDays === null || !Number.isInteger(audit.ageDays) || audit.ageDays < 0 ||
        day(observed) - day(audit.stateSince) !== audit.ageDays) return 'Verify history';
    if (audit.blockers.length || audit.consumerCount !== 1 || !audit.consumers[0]?.endsWith('.astro'))
        return 'Manual review';
    if (audit.ageDays < 30) return 'Observing';
    return audit.eligible === true ? 'Ready for review' : 'Manual review';
}

export function lifecycle(snapshotData: Snapshot | undefined = snapshot, now = Date.now()) {
    const matches = snapshotData && Number.isFinite(day(snapshotData.observed)) &&
        Array.isArray(snapshotData.retired) && snapshotData.retired.every(r => r && typeof r.name === 'string' &&
            Number.isFinite(day(r.retired)) && /^[a-f0-9]{40}$/.test(r.sha)) &&
        Array.isArray(snapshotData.rows) &&
        snapshotData.rows.length === Object.keys(FLAGS).length &&
        new Set(snapshotData.rows.map(r => r?.name)).size === snapshotData.rows.length &&
        snapshotData.rows.every(r => r && Object.hasOwn(FLAGS, r.name) && FLAGS[r.name] === r.state &&
            Object.hasOwn(flagGroups, r.owner) && Object.hasOwn(flagGroups[r.owner as keyof typeof flagGroups], r.name) &&
            Array.isArray(r.blockers) && r.blockers.every(note => typeof note === 'string') &&
            Array.isArray(r.consumers) && r.consumers.every(path => typeof path === 'string' && path.startsWith('src/')) &&
            Number.isSafeInteger(r.consumerCount) &&
            r.consumers.length === Math.min(8, r.consumerCount) && policyFor(r.name).kind === r.kind);
    const report = matches ? snapshotData : null;
    const age = report ? Math.floor(now / dayMs) - day(report.observed) : NaN;
    const fresh = age >= 0 && age <= 7;
    const byName = new Map(report?.rows.map(row => [row.name, row]));
    const flags = Object.entries(flagGroups).flatMap(([owner, group]) => Object.entries(group).map(([name, state]) => {
        const { kind, condition } = policyFor(name);
        const audit = byName.get(name);
        return { name, state, owner, kind, condition, audit, review: review(audit, report?.observed, fresh) };
    })).sort((a, b) => a.name.localeCompare(b.name));
    return { flags, fresh, observed: report?.observed, retired: report?.retired ?? [] };
}

type Entry = ReturnType<typeof lifecycle>['flags'][number];
export const queues = [
    { id: 'all', label: 'All flags', match: () => true },
    { id: 'preview', label: 'Preview', match: (f: Entry) => f.state === 'preview' },
    { id: 'recent', label: 'Enabled under 30 days', match: (f: Entry) => f.state === 'on' && (f.audit?.ageDays ?? Infinity) < 30 },
    { id: 'older', label: 'Enabled for 30+ days', match: (f: Entry) => f.state === 'on' && (f.audit?.ageDays ?? 0) >= 30 },
    { id: 'ready', label: 'Ready for review', match: (f: Entry) => f.review === 'Ready for review' },
    { id: 'manual', label: 'Releases needing manual review', match: (f: Entry) => f.review === 'Manual review' },
    { id: 'shared', label: 'Releases with multiple callers', match: (f: Entry) => f.review === 'Manual review' && (f.audit?.consumerCount ?? 0) > 1 },
    { id: 'observing', label: 'Releases still under observation', match: (f: Entry) => f.review === 'Observing' },
    { id: 'verify', label: 'Releases needing a new audit', match: (f: Entry) => f.review === 'Verify history' || f.review === 'Refresh audit' },
    { id: 'controls', label: 'Ongoing controls', match: (f: Entry) => f.kind === 'entitlement' || f.kind === 'operational' },
    { id: 'stale', label: 'Preview for 90+ days', match: (f: Entry) => f.state === 'preview' && (f.audit?.ageDays ?? 0) >= 90 },
];
