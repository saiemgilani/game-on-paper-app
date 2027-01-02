// Offline only. No provider, SQL, Worker or environment bindings.
import { isDeepStrictEqual as equal } from 'node:util';
import { checkedJournal } from './journal.mjs';

const fixture = id => typeof id === 'string' && /^fixture-[a-f0-9]{32}$/.test(id);
const tiers = new Map([['plus', 0], ['analyst', 1], ['pro', 2], ['program', 3], ['agency', 3]]);
const check = ok => { if (!ok) throw new Error('Invalid synthetic inventory'); };

function sameRun(report, control) {
    return report?.livemode === false && report.snapshot === control.snapshot && report.cutoff === control.cutoff;
}

function index(rows, key) {
    check(Array.isArray(rows));
    const entries = new Map();
    for (const row of rows) {
        check(typeof row[key] === 'string' && !entries.has(row[key]));
        entries.set(row[key], row);
    }
    return entries;
}

// Mirror gop_stage.effective independently. A live add-on on another seat
// must never follow a customer when the winning subscription changes.
function expectedAccess(rows, cutoff) {
    const active = rows.filter(r => !r.canceled && r.expires > cutoff);
    const winner = active.filter(r => !r.parent).sort((a, b) =>
        tiers.get(b.product) - tiers.get(a.product) || b.expires - a.expires ||
        (a.source < b.source ? -1 : 1))[0];
    if (!winner) return null;
    const addons = [...new Set(active.filter(r => r.parent === winner.source).map(r => r.product))].sort();
    return {
        tier: winner.product, expires: winner.expires,
        ...(winner.scope && { team: winner.scope }), ...(addons.length && { addons }),
    };
}

function compare(copy, control, subjects, grants, baseline) {
    check(sameRun(copy, control));
    const accounts = index(copy.accounts, 'subject');
    const actual = index(copy.grants, 'source');
    let grantDrift = 0;
    for (const source of new Set([...actual.keys(), ...grants.keys()])) {
        if (!equal(actual.get(source), grants.get(source))) grantDrift++;
    }
    const counts = {
        accounts: accounts.size, grants: actual.size, grantDrift,
        missing: 0, extra: 0, erased: 0, paid: 0, unexpectedPaid: 0, accessDrift: 0,
        profileDrift: 0, quotaDrift: 0, revocationDrift: 0,
    };
    for (const actor of accounts.keys()) if (!subjects.has(actor)) counts.extra++;
    for (const [actor, expected] of subjects) {
        const row = accounts.get(actor);
        if (!row) { counts.missing++; continue; }
        check(typeof row.erased === 'boolean' && Number.isSafeInteger(row.since) && row.since >= 0 &&
            row.since <= control.cutoff &&
            Number.isSafeInteger(row.used) && row.used >= 0 && row.used <= 100 &&
            typeof row.day === 'string' && Number.isFinite(Date.parse(row.day)) &&
            new Date(row.day).toISOString().slice(0, 10) === row.day &&
            Date.parse(row.day) <= control.cutoff * 1000);
        check(row.erased
            ? equal(row.profile, {}) && row.used === 0 && row.entitlement === null && expected === null
            : typeof row.profile?.name === 'string' && Object.keys(row.profile).length === 1 && /^Synthetic [A-Z]{1,8}$/.test(row.profile.name));
        if (row.erased) counts.erased++;
        if (row.entitlement != null) {
            counts.paid++;
            if (!expected) counts.unexpectedPaid++;
        }
        if (!equal(row.entitlement, expected)) counts.accessDrift++;
        if (baseline) {
            const prior = baseline.get(actor);
            if (!prior || !equal(prior.profile, row.profile) || prior.erased !== row.erased) counts.profileDrift++;
            if (!prior || prior.day !== row.day || prior.used !== row.used) counts.quotaDrift++;
            if (!prior || prior.since !== row.since) counts.revocationDrift++;
        }
    }
    return { accounts, counts };
}

// Compare only opaque synthetic identity labels, never secrets or URLs.
function isolated(bindings) {
    const seen = new Set();
    for (const env of ['production', 'preview', 'development', 'rehearsal']) {
        for (const field of ['project', 'operator', 'worker', 'billing', 'service', 'signer']) {
            const id = bindings?.[env]?.[field];
            if (!fixture(id) || seen.has(id)) return false;
            seen.add(id);
        }
    }
    return true;
}

export function inventory(input) {
    // Never disclose invalid field values or use a rehearsal as approval.
    const hold = { authorizeTraffic: false, syntheticPass: false };
    try {
        const { pages, control, manifest, recovery, bindings } = input;
        const journal = checkedJournal(pages, control);
        check(sameRun(manifest, control) && Array.isArray(manifest.subjects) && manifest.subjects.length);
        const groups = new Map();
        for (const actor of manifest.subjects) {
            check(fixture(actor) && !groups.has(actor));
            groups.set(actor, []);
        }
        for (const row of journal) {
            check(groups.has(row.subject));
            groups.get(row.subject).push(row);
        }
        const expected = new Map();
        for (const [subject, rows] of groups) expected.set(subject, expectedAccess(rows, control.cutoff));
        const grants = index(journal, 'source');
        const blockers = [];
        if (!isolated(bindings)) blockers.push('isolation');
        if (!sameRun(recovery, control) || recovery.writerFenced !== true ||
            recovery.independentRestore !== true || recovery.clientsReconnected !== true ||
            recovery.trigger !== 'automatic' || recovery.writeVerified !== true ||
            ![recovery.oldWriter, recovery.newWriter, recovery.oldZone, recovery.newZone].every(fixture) ||
            recovery.oldWriter === recovery.newWriter || recovery.oldZone === recovery.newZone ||
            recovery.pendingDeliveries !== 0) blockers.push('recovery');
        const copies = {};
        let baseline;
        for (const name of ['legacy', 'candidate', 'restored']) {
            const { accounts, counts } = compare(input[name], control, expected, grants, baseline);
            if (name === 'legacy') baseline = accounts;
            copies[name] = counts;
            if (counts.missing || counts.extra || counts.grantDrift || counts.accessDrift ||
                counts.profileDrift || counts.quotaDrift || counts.revocationDrift) blockers.push(name);
        }
        return {
            ...hold, syntheticPass: !blockers.length, blockers, copies,
            expected: {
                accounts: groups.size, purchases: grants.size, revisions: control.changes,
                paid: [...expected.values()].filter(Boolean).length,
                canceled: journal.filter(row => row.canceled).length,
                expired: journal.filter(row => !row.canceled && row.expires <= control.cutoff).length,
            },
        };
    } catch {
        return { ...hold, blockers: ['invalid-evidence'] };
    }
}
