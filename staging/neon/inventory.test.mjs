import assert from 'node:assert/strict';
import test from 'node:test';
import { inventory } from './inventory.mjs';

const token = n => n.toString(16).padStart(32, '0');
const actor = n => 'fixture-' + token(n);
const day = '2026-05-01';
const cutoff = Date.parse(day) / 1000;
const expires = cutoff + 3600;
const context = { snapshot: actor(99), livemode: false, cutoff };

function example() {
    // Normalized independent observations. Do not derive the expected
    // entitlement from the implementation under test.
    const purchases = [
        [0, 'gop_plus_monthly'], [0, 'program'], [0, 'portal'],
        [1, 'gop_pro_annual'], [2, 'agency'], [3, 'gop_analyst_annual'],
    ];
    const data = purchases.map(([n, sku], i) => ({
        owner: actor(n), sku, revision: n === 1 ? 2 : 1,
        expires: n === 2 ? cutoff : expires, livemode: false,
        status: n === 1 ? 'canceled' : 'paid',
        source: [sku.startsWith('gop_') ? 'card' : 'invoice', actor(n), token(i)].join(':'),
        ...(['program', 'agency'].includes(sku) && { scope: 'Synthetic AA' }),
        ...(sku === 'portal' && { parent: 'invoice:' + actor(0) + ':' + token(1) }),
    }));
    const history = data.map(row => ({ ...row, at: cutoff - 1 }));
    history.push({ ...data[3], at: cutoff - 2, status: 'paid', revision: 1 });
    const entitlement = [
        { tier: 'program', expires, team: 'Synthetic AA', addons: ['portal'] },
        null, null, { tier: 'analyst', expires }, null, null,
    ];
    const accounts = entitlement.map((value, n) => ({
        subject: actor(n), erased: n === 5, day, used: n === 0 ? 99 : 0, since: n + 12,
        profile: n === 5 ? {} : { name: 'Synthetic ' + String.fromCharCode(65 + n) },
        entitlement: value,
    }));
    const grants = data.map(r => ({
        subject: r.owner, source: r.source, expires: r.expires, revision: r.revision,
        product: r.sku.split('_')[1] ?? r.sku, canceled: r.status === 'canceled',
        ...(r.scope && { scope: r.scope }), ...(r.parent && { parent: r.parent }),
    }));
    const copy = { ...context, accounts, grants };
    let n = 100;
    const bindings = {};
    for (const env of ['production', 'preview', 'development', 'rehearsal']) {
        bindings[env] = Object.fromEntries(['project', 'operator', 'worker', 'billing', 'service', 'signer']
            .map(k => [k, actor(n++)]));
    }
    return {
        manifest: { ...context, subjects: accounts.map(a => a.subject) },
        control: { ...context, total: 6, changes: 7, history },
        pages: [0, 1].map(i => ({
            ...context, number: i + 1, has_more: i === 0, data: data.slice(i * 3, i * 3 + 3),
        })),
        legacy: copy, candidate: structuredClone(copy), restored: structuredClone(copy),
        bindings, recovery: {
            ...context, writerFenced: true, independentRestore: true, clientsReconnected: true,
            pendingDeliveries: 0, trigger: 'automatic', writeVerified: true,
            oldWriter: actor(50), newWriter: actor(51), oldZone: actor(52), newZone: actor(53),
        },
    };
}

test('two issuer pages and three snapshots match without exposing any owner or approving traffic', () => {
    const input = example();
    input.restored.grants.reverse();
    input.candidate.accounts.reverse();
    const report = inventory(input);
    assert.equal(report.syntheticPass, true);
    assert.equal(report.authorizeTraffic, false);
    assert.deepEqual(report.expected, { accounts: 6, purchases: 6, revisions: 7, paid: 2, canceled: 1, expired: 1 });
    assert.equal(report.copies.restored.erased, 1);
    assert.doesNotMatch(JSON.stringify(report), /Synthetic|fixture-|2026/);
});

test('counts unexplained paid accounts after expiration, cancellation and an unsolicited grant', () => {
    const input = example();
    for (const n of [1, 2, 4]) input.legacy.accounts[n].entitlement = { tier: 'plus', expires };
    const report = inventory(input);
    assert.equal(report.copies.legacy.unexpectedPaid, 3);
    assert.equal(report.copies.legacy.paid, 5);
    assert.deepEqual(report.blockers, ['legacy']);
    assert.equal(report.syntheticPass, false);
});

test('counts quota, tombstone, profile and revocation drift independently', () => {
    const input = example();
    const accounts = input.restored.accounts;
    accounts[0].used = 0;
    accounts[1].since = 0;
    accounts[2].profile.name = 'Synthetic XX';
    accounts[5].erased = false;
    accounts[5].profile = { name: 'Synthetic ZZ' };
    const { copies, blockers } = inventory(input);
    assert.deepEqual(blockers, ['restored']);
    assert.equal(copies.restored.profileDrift, 2);
    assert.equal(copies.restored.revocationDrift, 1);
    assert.equal(copies.restored.quotaDrift, 1);
});

for (const [reason, mutate] of Object.entries({
    'stale restored copy': i => i.restored.cutoff--,
    'different snapshot': i => i.manifest.snapshot = actor(111),
    'missing parent purchase': i => i.candidate.grants.splice(1, 1),
    'wrong add-on': i => i.candidate.accounts[0].entitlement.addons = ['dossier'],
    'identical wrong tier on every copy': i => {
        for (const copy of [i.legacy, i.restored, i.candidate]) copy.accounts[3].entitlement.tier = 'pro';
    },
    'missing profile replaced by extra': i => i.restored.accounts[1].subject = actor(555),
    'missing free subject from all copies': i => {
        for (const copy of [i.legacy, i.restored, i.candidate]) copy.accounts.splice(4, 1);
    },
    'duplicate purchase': i => i.legacy.grants.push(i.legacy.grants[0]),
    'duplicate account': i => i.legacy.accounts.push(i.legacy.accounts[0]),
    'omitted cancellation': i => i.control.history.splice(3, 1),
    'live input': i => i.pages[0].livemode = true,
    'out-of-range exports': i => i.candidate.accounts[0].used = 101,
    'missing counter': i => delete i.legacy.accounts[0].used,
    'invalid grant state': i => i.candidate.grants[0].revision++,
    'manual switch': i => i.recovery.trigger = 'manual',
    'same writer': i => i.recovery.newWriter = i.recovery.oldWriter,
    'same zone': i => i.recovery.newZone = i.recovery.oldZone,
    'write not verified': i => i.recovery.writeVerified = false,
    'future session watermark': i => i.legacy.accounts[0].since = cutoff + 1,
    'unknown profile field': i => i.legacy.accounts[0].profile.email = 'fixture-contact',
    'unfenced writer': i => i.recovery.writerFenced = 'true',
    'unproven restore': i => delete i.recovery.independentRestore,
    'client outage': i => i.recovery.clientsReconnected = false,
    'delivery backlog': i => i.recovery.pendingDeliveries = 1,
    'unconfirmed binding': i => delete i.bindings.development.signer,
    'shared role': i => i.bindings.production.billing = i.bindings.rehearsal.operator,
    'shared project': i => i.bindings.production.project = i.bindings.preview.project,
    'service signing reuse': i => i.bindings.rehearsal.signer = i.bindings.rehearsal.service,
})) {
    test('hold on ' + reason, () => {
        const input = example();
        mutate(input);
        const report = inventory(input);
        assert.equal(report.syntheticPass, false);
        assert.equal(report.authorizeTraffic, false);
        assert.doesNotMatch(JSON.stringify(report), /Synthetic|fixture-|2026/);
    });
}


test('equal-rank seats use expiry then source order, never transferring another seat’s add-ons', () => {
    for (const [id, change, product] of [[9, 0, 'program'], [0, 0, 'agency'], [9, 1, 'agency']]) {
        const input = example();
        const source = 'invoice:' + actor(0) + ':' + token(id);
        const purchase = { ...input.pages[0].data[1], sku: 'agency', source, expires: expires + change };
        input.pages[1].data.push(purchase);
        input.control.history.push({ ...purchase, at: cutoff });
        input.control.changes++;
        input.control.total++;
        for (const copy of [input.legacy, input.restored, input.candidate]) {
            copy.grants.push({ ...copy.grants[1], product: 'agency', source, expires: expires + change });
            if (product === 'agency') {
                copy.accounts[0].entitlement = { tier: product, expires: expires + change, team: 'Synthetic AA' };
            }
        }
        assert.equal(inventory(input).syntheticPass, true);
        input.candidate.accounts[0].entitlement.addons = ['dossier'];
        assert.deepEqual(inventory(input).blockers, ['candidate']);
    }
});
