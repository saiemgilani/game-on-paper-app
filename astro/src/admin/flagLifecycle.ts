import { policyFor } from '../features/flags/lifecycle';
import { flagGroups, FLAGS } from '../features/flags/registry';

interface Observation {
    name: string;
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

export function lifecycle(snapshotData: Snapshot | undefined = snapshot) {
    const matches = snapshotData && snapshotData.rows.length === Object.keys(FLAGS).length &&
        new Set(snapshotData.rows.map(r => r.name)).size === snapshotData.rows.length &&
        snapshotData.rows.every(r => Object.hasOwn(FLAGS, r.name) && FLAGS[r.name] === r.state &&
            policyFor(r.name).kind === r.kind);
    const report = matches ? snapshotData : null;
    const byName = new Map(report?.rows.map(row => [row.name, row]));
    const flags = Object.entries(flagGroups).flatMap(([owner, group]) => Object.entries(group).map(([name, state]) => {
        const { kind, condition } = policyFor(name);
        const audit = byName.get(name);
        return { name, state, owner, kind, condition, audit };
    })).sort((a, b) => a.name.localeCompare(b.name));
    return { flags, observed: report?.observed, retired: report?.retired ?? [] };
}

type Entry = ReturnType<typeof lifecycle>['flags'][number];
export const queues = [
    { id: 'all', label: 'All flags', match: () => true },
    { id: 'preview', label: 'Preview', match: (f: Entry) => f.state === 'preview' },
    { id: 'recent', label: 'Enabled under 30 days', match: (f: Entry) => f.state === 'on' && (f.audit?.ageDays ?? Infinity) < 30 },
    { id: 'older', label: 'Enabled for 30+ days', match: (f: Entry) => f.state === 'on' && (f.audit?.ageDays ?? 0) >= 30 },
    { id: 'ready', label: 'Ready for review', match: (f: Entry) => f.audit?.eligible === true },
    { id: 'controls', label: 'Ongoing controls', match: (f: Entry) => f.kind === 'entitlement' || f.kind === 'operational' },
    { id: 'stale', label: 'Preview for 90+ days', match: (f: Entry) => f.state === 'preview' && (f.audit?.ageDays ?? 0) >= 90 },
];
