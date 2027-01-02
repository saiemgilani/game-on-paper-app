import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import { reconciliationDelivery } from './reconcile.mjs';
import { classify, exercise } from './continuity.mjs';
import { grantDispatcher, loadPortfolios } from './portfolio.mjs';
import propagation from './propagation.mjs';
import { client, drainBilling, sync } from './database.mjs';
import { bundle, cookies, runtime } from './runtime.mjs';
import { copyRevocations, freeze, load, prepareReturn, readCopy, restore, stores, writeCopy } from './transfer.mjs';

const id = () => randomBytes(16).toString('hex');
const actor = () => 'fixture-' + id();
const [a, b, c] = [actor(), actor(), actor()];
const d = actor();
const actors = [a, b, c, d];
const key = id() + id();
const signing = id() + id();
const script = await bundle();
const { mintProCookie, grantEntitlement, revokeEntitlement } = await cookies();
const owner = async subject => 'gop_pro=' + await mintProCookie(subject + '@example.invalid', key);
const legacy = (run = '') => runtime(script, {
    STAGE: 'synthetic', STORE: 'legacy', COOKIE: key, RETURN_RUN: run,
}, true);
const currentDay = () => new Date().toISOString().slice(0, 10);

async function call(worker, subject, route = 'GET /me', body, extra = {}) {
    const [method, path] = route.split(' ');
    const response = await worker.dispatchFetch('https://fixture.invalid' + path, {
        method, headers: { Cookie: subject ? await owner(subject) : '', ...extra },
        body: body && JSON.stringify(body),
    });
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    return { status: response.status, data: await response.json() };
}

function event(subject, offset, status = 'active', invoice = 'paid') {
    const token = subject.replace('-', '_');
    return {
        id: 'evt_fixture_' + id(), type: 'customer.subscription.updated', livemode: false,
        created: Math.floor(Date.now() / 1000) - 60 + offset,
        data: { object: {
            id: 'sub_' + token, customer: 'cus_' + token, status, livemode: false,
            metadata: { fixture: subject, gop_email: subject + '@example.invalid' },
            latest_invoice: { status: invoice },
            items: { has_more: false, data: [{
                price: { lookup_key: 'gop_plus_monthly', livemode: false },
                current_period_end: Math.floor(Date.now() / 1000) + 86400,
            }] },
        } },
    };
}

function deliver(worker, payload, secret = signing) {
    const ts = Math.floor(Date.now() / 1000);
    const mac = createHmac('sha256', secret).update(ts + '.' + JSON.stringify(payload)).digest('hex');
    return call(worker, null, 'POST /subscription', payload, { 'Stripe-Signature': 't=' + ts + ',v1=' + mac });
}

function seed(n) {
    return { profile: { name: 'Synthetic A', providers: { email: currentDay() } },
        views: {}, entitlement: null, erased: null, counter: { day: currentDay(), n } };
}

test('legacy account reads use real GoP cookies, KV and R2 without external access', async () => {
    const worker = legacy();
    try {
        const target = await stores(worker);
        await writeCopy(target, a, seed(97));
        assert.equal((await call(worker, null)).status, 401);
        assert.equal((await call(worker, a, 'GET /me', null, { Cookie: 'gop_pro=invalid' })).status, 401);
        assert.equal((await call(worker, a)).data.used, 97);
        assert.equal((await call(worker, a, 'PATCH /me', { name: 'Synthetic B' })).status, 200);
        assert.equal((await call(worker, a)).data.profile.name, 'Synthetic B');
        assert.equal((await call(worker, a, 'POST /export')).status, 403);
        await target.kv.put('pro:since:' + a + '@example.invalid', String(Math.floor(Date.now() / 1000) + 60));
        assert.equal((await call(worker, a)).status, 401);
    } finally {
        await worker.dispose();
    }
});

test('unavailable Neon fails closed without serving legacy data', async () => {
    const worker = runtime(script, { STAGE: 'synthetic', STORE: 'neon', COOKIE: key, RUN: randomUUID(),
        HOST: 'ep-fixture.c-17.us-east-1.aws.neon.tech', WORKER: id() }, true);
    try {
        await writeCopy(await stores(worker), a, seed(90));
        assert.deepEqual(await call(worker, a), { status: 503, data: {} });
    } finally {
        await worker.dispose();
    }
});

test('regional preparation compares frozen copies and never releases either writer', async () => {
    const run = randomUUID();
    const west = legacy(run);
    const east = legacy(run);
    const source = legacy();
    try {
        const left = await stores(west);
        const right = await stores(east);
        const sessions = await stores(source);
        const row = {
            run, phase: 'frozen', grant_mode: false, subject: a, erased: false, profile: seed(0).profile,
            views: {}, entitlement: null, day: currentDay(), used: 97,
        };
        const tombstone = { ...row, subject: b, erased: true, used: 0 };
        const prepare = (target, rows = [row, tombstone]) =>
            prepareReturn(run, [a, b], rows, target, sessions);
        for (const change of [{ run: randomUUID() }, { phase: 'active' }, { subject: b }]) {
            await assert.rejects(prepare(left, [{ ...row, ...change }, tombstone]), /manifest/);
        }
        await assert.rejects(prepare(right, [{ ...row, grant_mode: undefined }, tombstone]), /grant-aware/);
        for (const change of [{ used: null }, { day: '2024-02-31' }, { day: '9999-01-01' }, { day: [currentDay()] }]) {
            await assert.rejects(prepare(right, [{ ...row, ...change }, tombstone]), /Incomplete/);
            assert.equal((await readCopy(right, a)).counter, null);
        }
        await assert.rejects(prepare({ ...left, r2: {
            put() { throw new Error('interruption'); },
            get: k => left.r2.get(k), delete: k => left.r2.delete(k),
        } }), /interruption/);
        assert.equal((await call(west, a)).status, 503);
        const receipt = await prepare(left);
        assert.equal(await prepare(right, [tombstone, row]), receipt);
        assert.equal((await readCopy(left, b)).erased, '1');
        assert.equal((await readCopy(right, a)).counter.n, 97);
        await right.kv.put('pro:since:' + a + '@example.invalid', '100');
        assert.notEqual(await prepare(right), receipt);
        for (const worker of [west, east]) {
            assert.equal((await call(worker, a, 'POST /export')).status, 503);
        }
        await left.kv.put('fixture:returned', run);
        await assert.rejects(prepare(left), /sealed/);
        assert.equal((await call(west, a)).status, 200);
        assert.equal((await call(east, a)).status, 503);
    } finally {
        await Promise.all([source.dispose(), west.dispose(), east.dispose()]);
    }
});

test('isolated Neon cutover, concurrency, billing, erasure and interrupted rollback', {
    skip: process.env.GOP_STAGE_MODE !== 'synthetic',
}, async () => {
    const { GOP_STAGE_HOST: host, GOP_STAGE_OPERATOR: operator, GOP_STAGE_PROJECT: project } = process.env;
    assert.ok(process.env.GOP_STAGE_BRANCH);
    const admin = client(host, 'gop_migrate11', operator);
    const [{ ok }] = await admin`select current_setting('neon.project_id')=${project}
        and current_setting('neon.branch_id')=${process.env.GOP_STAGE_BRANCH}
        and to_regnamespace('sdv_access') is null and to_regnamespace('sdv_site') is null
        and not has_table_privilege('gop_worker11','gop_stage.accounts','select')
        and not has_function_privilege('gop_worker11','gop_stage.sync(uuid,text,jsonb)','execute')
        and not has_function_privilege('gop_billing11','gop_stage.request(uuid,text,text,jsonb)','execute') as ok`;
    assert.equal(ok, true);
    const run = randomUUID();
    const before = legacy();
    const neon = runtime(script, { STAGE: 'synthetic', STORE: 'neon', COOKIE: key, SIGNING: signing,
        RUN: run, HOST: host, WORKER: process.env.GOP_STAGE_WORKER, BILLING: process.env.GOP_STAGE_BILLING });
    const after = legacy(run);
    try {
        const source = await stores(before);
        for (const member of actors) await writeCopy(source, member, seed(member === a ? 97 : 0));
        const paid = seed(2);
        const sub = 'sub_' + d.replace('-', '_');
        paid.entitlement = { tier: 'plus', sub, expires: new Date(Date.now() + 86400000).toISOString() };
        paid.views[sub] = { status: 'active', customer: 'cus_' + d.replace('-', '_'),
            plan: 'gop_plus_monthly', periodEnd: Math.floor(Date.now() / 1000) + 86400,
            cancelAtPeriodEnd: false, cancelAt: null, at: Date.now() };
        await writeCopy(source, d, paid);
        const existing = await call(before, d);
        assert.equal(existing.data.access.tier, 'plus');
        const stamp = Math.floor(Date.now() / 1000) - 30;
        const stale = { Cookie: 'gop_pro=' + await mintProCookie(a + '@example.invalid', key, stamp - 1) };
        await source.kv.put('pro:since:' + a + '@example.invalid', String(stamp));
        assert.equal((await call(before, a, 'GET /me', null, stale)).status, 401);
        const sessions = await stores(neon);
        await copyRevocations(actors, source, sessions);
        const old = await call(before, a);
        assert.equal(old.status, 200);
        await assert.rejects(load(admin, run, actors, source), /writer/);
        await source.kv.put('fixture:frozen', run);
        assert.equal((await call(before, d, 'POST /export')).status, 503);
        await load(admin, run, actors, source);
        await before.dispose();
        assert.deepEqual(await call(neon, d), existing);
        assert.equal((await deliver(neon, event(d, 1, 'canceled'))).status, 409);
        assert.deepEqual(await call(neon, a), old);
        assert.equal((await call(neon, a, 'GET /me', null, stale)).status, 401);
        assert.equal((await call(neon, a, 'PATCH /me', { actor: b, name: 'Synthetic Z' })).status, 400);
        assert.equal((await call(neon, actor())).status, 404);
        assert.equal((await call(neon, a, 'PATCH /me', { name: 'Synthetic C' })).status, 200);
        assert.equal((await call(neon, b)).data.profile.name, 'Synthetic A');
        const grant = event(a, 2);
        assert.equal((await deliver(neon, grant, id())).status, 400);
        assert.equal((await deliver(neon, { ...grant, livemode: true })).status, 400);
        const mismatch = event(a, 2);
        mismatch.data.object.customer = 'cus_' + b.replace('-', '_');
        assert.equal((await deliver(neon, mismatch)).status, 400);
        assert.equal((await deliver(neon, grant)).status, 200);
        assert.equal((await deliver(neon, grant)).data.duplicate, true);
        assert.equal((await deliver(neon, event(a, 0, 'canceled'))).status, 409);
        assert.equal((await deliver(neon, event(b, 1, 'active', 'open'))).status, 200);
        assert.equal((await call(neon, b, 'POST /export')).status, 403);
        assert.equal((await deliver(neon, event(b, 3))).status, 200);
        assert.equal((await call(neon, b, 'POST /export')).status, 200);
        assert.equal((await deliver(neon, event(b, 4, 'canceled'))).status, 200);
        assert.equal((await deliver(neon, event(b, 5))).status, 409);
        assert.equal((await call(neon, b, 'POST /export')).status, 403);
        assert.equal((await call(neon, c, 'DELETE /me')).status, 200);
        assert.equal((await call(neon, c)).status, 404);
        assert.equal((await deliver(neon, event(c, 6))).status, 404);
        const results = await Promise.all(Array.from({ length: 16 }, () => call(neon, a, 'POST /export')));
        assert.equal(results.filter(r => r.status === 200).length, 3);
        assert.equal(results.filter(r => r.status === 429).length, 13);
        const timings = [];
        for (let i = 0; i < 25; i++) {
            const start = performance.now();
            assert.equal((await call(neon, a)).data.used, 100);
            timings.push(performance.now() - start);
        }
        timings.sort((x, y) => x - y);
        console.log('Warm Worker reads, median/p95 ms', timings[12].toFixed(1), timings[23].toFixed(1));

        const saved = await call(neon, a);
        const canceled = await call(neon, b);
        const target = await stores(after);
        await writeCopy(target, c, seed(65));
        assert.equal((await call(after, a)).status, 503);
        await assert.rejects(restore(admin, run, actors, target, sessions), /manifest/);
        const started = performance.now();
        await freeze(admin, run);
        assert.equal((await call(neon, a, 'PATCH /me', { name: 'Synthetic X' })).status, 503);
        assert.equal((await call(neon, b, 'POST /export')).status, 503);
        await assert.rejects(restore(admin, run, [a, b], target, sessions), /manifest/);
        await assert.rejects(restore(admin, run, actors, { ...target,
            r2: { put() { throw new Error('Interrupted copy'); }, get: k => target.r2.get(k), delete: k => target.r2.delete(k) },
        }, sessions), /Interrupted copy/);
        assert.equal((await call(after, a)).status, 503);
        assert.equal((await call(neon, a)).status, 503);
        await restore(admin, run, actors, target, sessions);
        assert.equal((await call(after, a, 'GET /me', null, stale)).status, 401);
        assert.deepEqual(await call(after, a), saved);
        assert.deepEqual(await call(after, b), canceled);
        assert.deepEqual(await call(after, d), existing);
        assert.equal((await call(after, d, 'POST /export')).status, 200);
        assert.equal((await call(after, d)).data.used, 3);
        assert.equal((await call(after, c)).status, 404);
        console.log('Freeze through verified retry ms', Math.round(performance.now() - started));
        assert.equal((await readCopy(target, c)).counter, null);
        assert.equal((await call(after, a, 'POST /export')).status, 429);
        assert.equal((await call(after, b, 'POST /export')).status, 403);
        assert.equal((await call(after, a, 'PATCH /me', { name: 'Synthetic D' })).status, 200);
        assert.equal((await call(after, a)).data.profile.name, 'Synthetic D');
        assert.equal((await call(neon, a)).status, 503);
        await assert.rejects(restore(admin, run, actors, target, sessions), /manifest/);
    } finally {
        await Promise.all([before.dispose(), neon.dispose(), after.dispose()]);
        await admin`delete from gop_stage.runs where id=${run}`;
    }
});

test('fixture reconciliation rejects unpaid upgrades and cross-customer snapshots', () => {
    const sub = event(a, 0).data.object;
    const at = Math.floor(Date.now() / 1000) - 10;
    for (const bad of [{ livemode: true }, { customer: 'cus_test_other' },
        { latest_invoice: { status: 'open' } }, { items: { data: [] } }]) {
        assert.throws(() => reconciliationDelivery({ ...sub, ...bad }, at, signing));
    }
    const signed = reconciliationDelivery(sub, at, signing);
    const reordered = Object.fromEntries(Object.entries(sub).reverse());
    assert.equal(reconciliationDelivery(reordered, at, signing).body, signed.body);
});

test('a signed reconciliation repairs missing events across the six card plans', {
    skip: process.env.GOP_STAGE_MODE !== 'synthetic',
}, async () => {
    const { GOP_STAGE_HOST: host, GOP_STAGE_OPERATOR: operator, GOP_STAGE_PROJECT: project } = process.env;
    assert.ok(process.env.GOP_STAGE_BRANCH);
    const admin = client(host, 'gop_migrate11', operator);
    const [{ ok }] = await admin`select current_setting('neon.project_id')=${project}
        and current_setting('neon.branch_id')=${process.env.GOP_STAGE_BRANCH}
        and current_user='gop_migrate11' and to_regnamespace('sdv_access') is null as ok`;
    assert.equal(ok, true);
    const run = randomUUID();
    const worker = runtime(script, { STAGE: 'synthetic', STORE: 'neon', COOKIE: key, SIGNING: signing,
        RUN: run, HOST: host, WORKER: process.env.GOP_STAGE_WORKER, BILLING: process.env.GOP_STAGE_BILLING });
    const sub = event(a, 0).data.object;
    const replay = async at => {
        const signed = reconciliationDelivery(sub, at, signing);
        return worker.dispatchFetch('https://fixture.invalid/subscription', { method: 'POST', ...signed });
    };
    try {
        await admin`insert into gop_stage.runs values(${run},'active')`;
        await admin`insert into gop_stage.accounts(run,subject,day,used) values(${run},${a},current_date,0)`;
        // Reject unsupported grants in the billing role too. Every rejection
        // must leave the account and the receipt journal untouched.
        const binding = { HOST: host, BILLING: process.env.GOP_STAGE_BILLING, RUN: run };
        const view = { customer: sub.customer, plan: 'gop_pro_monthly', status: 'active' };
        const views = { [sub.id]: view };
        const base = { sub: sub.id, tier: 'pro', expires: new Date(Date.now() + 86400000).toISOString() };
        for (const [entitlement, snapshot] of [
            [{ ...base, tier: 'program', contract: 'Synthetic Program' }, views],
            [{ ...base, tier: 'agency', contract: 'Synthetic Agency' }, views],
            [{ ...base, addons: ['portal', 'dossier'] }, views],
            [{ ...base, plusSub: 'sub_fixture_other', plusExpires: base.expires }, views],
            [base, { ...views, sub_fixture_other: view }],
        ]) {
            const result = await sync(binding, a, {
                event: 'evt_fixture_' + id(), issued: 1, version: 0, ended: false, entitlement, views: snapshot,
            });
            assert.equal(result.status, 400);
        }
        const [unchanged] = await admin`select version, entitlement, views,
            not exists(select from gop_stage.events where run=${run}) as empty
            from gop_stage.accounts where run=${run} and subject=${a}`;
        assert.deepEqual(unchanged, { version: 0, entitlement: null, views: {}, empty: true });
        let observed = Math.floor(Date.now() / 1000) - 40;
        for (const tier of ['plus', 'analyst', 'pro']) {
            for (const cadence of ['monthly', 'annual']) {
                sub.items.data[0].price.lookup_key = 'gop_' + tier + '_' + cadence;
                sub.items.data[0].current_period_end += 60;
                assert.equal((await replay(++observed)).status, 200);
                assert.equal((await (await replay(observed)).json()).duplicate, true);
                assert.equal((await call(worker, a)).data.access.tier, tier);
            }
        }
        sub.status = 'canceled';
        assert.equal((await replay(observed - 1)).status, 409);
        assert.equal((await replay(++observed)).status, 200);
        sub.status = 'active';
        assert.equal((await replay(++observed)).status, 409);
        assert.equal((await call(worker, a)).data.access, null);
    } finally {
        await worker.dispose();
        await admin`delete from gop_stage.runs where id=${run}`;
    }
});

test('managed storage probe rejects lagging, deleted and unavailable markers', async () => {
    const RUN = randomUUID();
    const request = new Request('https://fixture.invalid/probe', { headers: { 'X-Rehearsal': RUN } });
    for (const marker of ['v1', 'v2', null]) {
        for (const value of ['v1', 'v2', null]) {
            const response = await propagation.fetch(request, {
                RUN, KV: { get: async () => marker },
                LOG: { get: async () => value && { text: async () => value } },
            });
            assert.equal(response.headers.get('cache-control'), 'no-store');
            assert.equal((await response.json()).approved, marker === 'v2' && value === 'v2');
        }
    }
    assert.equal((await propagation.fetch(request, {})).status, 404);
    const unavailable = await propagation.fetch(request, { RUN });
    assert.equal(unavailable.status, 503);
    assert.equal((await unavailable.json()).approved, false);
});


// Compare the real entitlement reducer with both the legacy Worker and the
// staging transfer boundary. Never collapse concurrent grants to one expiry.
test('invoiced seats retain add-ons on renewal, clear scope on transfer and block partial migration', async () => {
    const worker = legacy();
    const expires = new Date(Date.now() + 86400000).toISOString();
    try {
        const storage = await stores(worker);
        for (const tier of ['program', 'agency']) {
            const grant = { tier, expires, contract: 'Synthetic A', team: 'Fixture A', addons: ['portal', 'dossier'] };
            const seat = grantEntitlement(null, grant);
            const renewed = grantEntitlement(seat, { tier, expires, contract: 'synthetic a' });
            await writeCopy(storage, a, { ...seed(3), entitlement: renewed });
            const { status, data } = await call(worker, a);
            assert.equal(status, 200);
            assert.deepEqual(data.access, { tier, expires, team: grant.team, addons: grant.addons });
            const moved = grantEntitlement(renewed, { tier, expires, contract: 'Synthetic B' });
            assert.deepEqual(moved, { tier, expires, contract: 'Synthetic B' });
            const other = tier === 'program' ? 'agency' : 'program';
            assert.deepEqual(grantEntitlement(renewed, { tier: other, expires, contract: grant.contract }),
                { tier: other, expires, contract: grant.contract });
            assert.deepEqual(revokeEntitlement(renewed, 'pro', { sub: 'sub_fixture_other' }), renewed);
            assert.equal(grantEntitlement(renewed, { tier, expires, addons: [] }).addons, undefined);
        }
        const run = randomUUID();
        await storage.kv.put('fixture:frozen', run);
        await assert.rejects(load(null, run, [a], storage), /Unsupported legacy snapshot/);
    } finally {
        await worker.dispose();
    }
});

test('overlapping subscriptions keep their own expiry and cancellation owner', async () => {
    const expires = new Date(Date.now() + 86400000).toISOString();
    const plus = { tier: 'plus', sub: 'sub_fixture_plus', expires: new Date(Date.now() + 172800000).toISOString() };
    const pro = { tier: 'pro', sub: 'sub_fixture_pro', addons: ['portal'], expires };
    const combined = grantEntitlement(grantEntitlement(null, plus), pro);
    assert.deepEqual(grantEntitlement(grantEntitlement(null, pro), plus), combined);
    assert.deepEqual(revokeEntitlement(combined, 'pro', { sub: plus.sub }), combined);
    assert.deepEqual(revokeEntitlement(combined, 'pro', { sub: pro.sub }), plus);
    assert.deepEqual(revokeEntitlement(combined, 'plus', { sub: plus.sub }), pro);
    assert.deepEqual(revokeEntitlement(combined, 'pro', { sub: pro.sub, now: Date.parse(expires) }), plus);
    const worker = legacy();
    try {
        const storage = await stores(worker);
        const run = randomUUID();
        const sub = 'sub_' + a.replace('-', '_');
        const view = { at: Date.now(), status: 'active', plan: 'gop_pro_monthly', customer: 'cus_' + a.replace('-', '_') };
        await writeCopy(storage, b, seed(0));
        await storage.kv.put('fixture:frozen', run);
        for (const entitlement of [{ ...pro, sub }, { ...combined, sub, addons: undefined }]) {
            await writeCopy(storage, a, { ...seed(0), views: { [sub]: view }, entitlement });
            await assert.rejects(load(null, run, [b, a], storage), /Unsupported legacy snapshot/);
        }
        await writeCopy(storage, a, { ...seed(0), views: { [sub]: view, [plus.sub]: view } });
        await assert.rejects(load(null, run, [a], storage), /Unsupported legacy snapshot/);
    } finally {
        await worker.dispose();
    }
});

test('continuity rejects mismatched accounts, partial responses and unscoped targets', async () => {
    const good = { profile: { name: 'Synthetic A' }, used: 1, access: { tier: 'plus' } };
    assert.equal(classify(200, good, 'Synthetic A'), 'ok');
    assert.equal(classify(503, {}, 'Synthetic A'), 'unavailable');
    assert.throws(() => classify(200, good, 'Synthetic B'));
    assert.throws(() => classify(200, { ...good, used: 0 }, 'Synthetic A'));
    assert.throws(() => classify(503, good, 'Synthetic A'));
    assert.throws(() => classify(503, [], 'Synthetic A'));
    await assert.rejects(exercise({ GOP_STAGE_MODE: 'synthetic', GOP_STAGE_PROJECT: 'test',
        GOP_STAGE_BRANCH: 'test', GOP_STAGE_RUN: randomUUID() }, [a, b], 1, 12), /Invalid exercise/);
    await assert.rejects(exercise({}, [a, b], 1), /Invalid exercise/);
});


// Use new clients per call. Neon HTTP clients have a per-operation deadline.
const purchase = (subject, product, extra = {}) => ({
    source: (['plus', 'analyst', 'pro'].includes(product) ? 'card:' : 'invoice:') + subject + ':' + id(),
    product, revision: 1, expires: Math.floor(Date.now() / 1000) + 3600, canceled: false, ...extra,
});

function observeGrant(worker, run, subject, grant, payment = 'paid', secret = signing) {
    const ts = Math.floor(Date.now() / 1000);
    const body = { type: 'fixture.grant', livemode: false, actor: subject, run, grant, payment };
    const mac = createHmac('sha256', secret).update(ts + '.' + JSON.stringify(body)).digest('hex');
    return call(worker, null, 'POST /grant', body, { 'Stripe-Signature': 't=' + ts + ',v1=' + mac });
}

test('grant intake requires a signed, paid observation for this run', async () => {
    const run = randomUUID();
    const worker = runtime(script, { STAGE: 'synthetic', STORE: 'neon', RUN: run, SIGNING: signing }, true);
    const grant = purchase(a, 'pro');
    try {
        assert.equal((await observeGrant(worker, run, a, grant, 'paid', key)).status, 400);
        assert.equal((await observeGrant(worker, run, a, grant, 'open')).status, 400);
        assert.equal((await observeGrant(worker, randomUUID(), a, grant)).status, 400);
        const row = { actor: a, name: 'Synthetic A', day: currentDay(), used: 0, grants: [grant] };
        await assert.rejects(loadPortfolios(null, run, [{ ...row, actor: b }]), /manifest/);
        await assert.rejects(loadPortfolios(null, run, [row, row]), /manifest/);
        await assert.rejects(loadPortfolios(null, run, [{ ...row, grants: [grant, grant] }]), /manifest/);
    } finally {
        await worker.dispose();
    }
});

test('committed purchases survive dispatcher loss and reconcile with a separate journal', {
    skip: process.env.GOP_STAGE_MODE !== 'synthetic',
}, async () => {
    const env = process.env;
    const admin = () => client(env.GOP_STAGE_HOST, 'gop_migrate11', env.GOP_STAGE_OPERATOR);
    const [guard] = await admin()`select current_setting('neon.project_id') as project,
        current_setting('neon.branch_id') as branch, current_user as role`;
    assert.deepEqual(guard, { project: env.GOP_STAGE_PROJECT, branch: env.GOP_STAGE_BRANCH, role: 'gop_migrate11' });
    const run = randomUUID();
    const fixture = { HOST: env.GOP_STAGE_HOST, BILLING: env.GOP_STAGE_BILLING, RUN: run };
    const seat = purchase(a, 'program', { scope: 'Synthetic X' });
    const addon = purchase(a, 'portal', { parent: seat.source });
    const expected = [seat, addon].map(grant => ({ ...grant, subject: a }));
    const compare = async () => {
        const [row] = await admin()`select gop_stage.reconcile_purchases(
            ${run},${JSON.stringify(expected)}::jsonb) as report`;
        return row.report;
    };
    try {
        await loadPortfolios(admin(), run, [{ actor: a, name: 'Synthetic A', day: currentDay(), used: 0, grants: [] }]);
        for (const grant of [seat, addon]) {
            const send = client(fixture.HOST, 'gop_billing11', fixture.BILLING);
            const [row] = await send`select gop_stage.enqueue(${run},${a},true,${JSON.stringify(grant)}::jsonb) as accepted`;
            assert.ok(row.accepted.job);
        }
        assert.deepEqual(await compare(), { pending: 2, missing: 2, unexpected: 0, changed: 0 });
        assert.deepEqual(await drainBilling(fixture, 1), [201]);
        assert.deepEqual(await drainBilling(fixture), [201]);
        assert.deepEqual(await drainBilling(fixture), []);
        assert.deepEqual(await compare(), { pending: 0, missing: 0, unexpected: 0, changed: 0 });
    } finally {
        await admin()`delete from gop_stage.runs where id=${run}`;
    }
});

test('independent grant fleet preserves purchase ownership through load, concurrency and rollback', {
    skip: process.env.GOP_STAGE_MODE !== 'synthetic',
}, async () => {
    const env = process.env;
    const admin = () => client(env.GOP_STAGE_HOST, 'gop_migrate11', env.GOP_STAGE_OPERATOR);
    const [guard] = await admin()`select current_setting('neon.project_id') as project,
        current_setting('neon.branch_id') as branch, current_user as role,
        has_table_privilege('gop_worker11','gop_stage.grants','select') as direct,
        has_function_privilege('gop_worker11','gop_stage.observe(uuid,text,jsonb)','execute') as mutate,
        has_function_privilege('gop_billing11','gop_stage.handoff(uuid,uuid,text[])','execute') as promote`;
    assert.deepEqual(guard, { project: env.GOP_STAGE_PROJECT, branch: env.GOP_STAGE_BRANCH,
        role: 'gop_migrate11', direct: false, mutate: false, promote: false });

    const run = randomUUID(), next = randomUUID();
    const boundary = Math.floor(Date.now() / 1000) + 1800;
    const plus = purchase(a, 'plus', { expires: boundary + 30 });
    const pro = purchase(a, 'pro', { expires: boundary + 20 });
    const seat = purchase(a, 'program', { scope: 'Synthetic A', expires: boundary + 10 });
    const addon = purchase(a, 'portal', { parent: seat.source, expires: boundary });
    const expired = purchase(a, 'dossier', { parent: seat.source, expires: 1 });
    const agency = purchase(b, 'agency', { scope: 'Synthetic B' });
    const dossier = purchase(b, 'dossier', { parent: agency.source });
    const analyst = purchase(c, 'analyst');
    const records = [[addon, seat, pro, plus, expired], [agency, dossier], [analyst], []]
        .map((grants, i) => ({ grants, actor: actors[i], name: 'Synthetic ' + 'ABCD'[i], day: currentDay(), used: 0 }));
    const blocked = new Set();
    const spawn = (batch, i) => runtime(script, {
        STAGE: 'synthetic', STORE: 'neon', COOKIE: key, SIGNING: signing,
        RUN: batch, HOST: env.GOP_STAGE_HOST, WORKER: env.GOP_STAGE_WORKER, BILLING: env.GOP_STAGE_BILLING,
    }, () => blocked.has(i));
    const fleet = [0, 1, 2].map(i => spawn(run, i));
    const tier = async (worker, subject) => {
        const response = await call(worker, subject);
        assert.equal(response.status, 200);
        return response.data.access;
    };
    try {
        const invalid = { ...addon, parent: agency.source };
        await assert.rejects(loadPortfolios(admin(), run, [{ ...records[0], grants: [seat, invalid] }]), /invalid grant import/);
        await loadPortfolios(admin(), run, records);
        // Check exact expiry boundaries without sleeping or changing the database clock.
        const projections = await admin()`select value->>'tier' as tier, value->'addons' as extras
            from (select i, gop_stage.effective(${run},${a},to_timestamp(${boundary}::bigint+i)) as value
                from unnest(array[-1,0,10,20,30]) i) steps order by i`;
        assert.deepEqual(projections, [
            { tier: 'program', extras: ['portal'] }, { tier: 'program', extras: null },
            { tier: 'pro', extras: null }, { tier: 'plus', extras: null }, { tier: null, extras: null },
        ]);
        const [left, middle, right] = fleet;
        assert.deepEqual((await tier(left, a)).addons, ['portal']);
        assert.deepEqual((await tier(middle, b)).addons, ['dossier']);
        assert.equal((await tier(right, c)).tier, 'analyst');
        assert.equal((await call(left, d, 'POST /export')).status, 403);
        assert.equal((await deliver(left, event(a, 1))).status, 409);
        assert.equal((await observeGrant(middle, run, b, seat)).status, 400);
        assert.equal((await observeGrant(right, run, a, { ...seat, scope: 'Synthetic B', revision: 2 })).status, 409);
        const stale = { Cookie: 'gop_pro=' + await mintProCookie(c + '@example.invalid', key, Math.floor(Date.now() / 1000) - 60) };
        for (const worker of fleet) {
            await (await stores(worker)).kv.put('pro:since:' + c + '@example.invalid', String(Math.floor(Date.now() / 1000) - 30));
            assert.equal((await call(worker, c, 'GET /me', null, stale)).status, 401);
        }
        const grants = [seat, agency, analyst];
        const dispatch = grantDispatcher();
        for (let n = 1; n <= 36; n++) {
            // Each worker receives signed sessions, billing and metered work for different actors.
            const outcomes = await Promise.all(grants.map(async (grant, i) => {
                const actor = actors[i];
                const [read, charge, bill] = await Promise.all([
                    call(fleet[i], actor),
                    call(fleet[(i + 1) % 3], actor, 'POST /export'),
                    dispatch(() => observeGrant(fleet[(i + 2) % 3], run, actor, { ...grant, revision: n + 1 })),
                ]);
                return [read.status, read.data.profile?.name, read.data.access?.tier, charge.status, bill.status];
            }));
            assert.deepEqual(outcomes, grants.map((g, i) => [200, records[i].name, g.product, 200, 201]));
            if (n === 18) {
                blocked.add(0);
                assert.deepEqual(await call(left, a, 'POST /export'), { status: 503, data: {} });
                assert.equal((await call(middle, a)).data.used, n);
                blocked.clear();
                assert.equal((await call(left, a)).data.used, n);
            }
        }
        assert.equal((await observeGrant(left, run, a, { ...seat, revision: 36 })).status, 409);
        assert.equal((await observeGrant(right, run, a, { ...seat, revision: 37, expires: 1 })).status, 409);
        assert.equal((await observeGrant(left, run, b, { ...dossier, revision: 2, parent: seat.source })).status, 400);
        const cancel = (grant, revision) => ({ ...grant, canceled: true, revision });
        assert.equal((await observeGrant(left, run, a, cancel(seat, 38))).status, 201);
        assert.equal((await observeGrant(right, run, a, cancel(seat, 38))).status, 200);
        assert.equal((await observeGrant(middle, run, a, { ...seat, revision: 39 })).status, 409);
        assert.equal((await tier(middle, a)).tier, 'pro');
        assert.deepEqual((await tier(right, a)).addons, []);
        assert.equal((await observeGrant(right, run, b, cancel(dossier, 2))).status, 201);
        assert.deepEqual((await tier(left, b)).addons, []);
        assert.equal((await call(right, c, 'DELETE /me')).status, 200);
        assert.equal((await observeGrant(left, run, c, { ...analyst, revision: 38 })).status, 404);
        await freeze(admin(), run);
        assert.equal((await observeGrant(left, run, a, cancel(pro, 2))).status, 503);
        await assert.rejects(restore(admin(), run, actors, null, null), /grant-aware/);
        await assert.rejects(admin()`select gop_stage.handoff(${run},${next},${[a, b]})`, /invalid frozen/);
        assert.equal((await call(left, a)).status, 503);
        // Copy and verify revocation watermarks while both sides are sealed.
        const returned = spawn(next, 3);
        fleet.push(returned);
        for (const source of [left, middle, right]) {
            await copyRevocations(actors, await stores(source), await stores(returned));
        }
        assert.equal((await call(returned, a)).status, 503);
        await admin()`select gop_stage.handoff(${run},${next},${actors})`;
        assert.equal((await call(middle, a, 'POST /export')).status, 503);
        assert.equal((await call(returned, c)).status, 404);
        assert.equal((await call(returned, c, 'GET /me', null, stale)).status, 401);
        assert.equal((await call(returned, a)).data.used, 36);
        assert.equal((await call(returned, b)).data.used, 36);
        assert.equal((await tier(returned, b)).tier, 'agency');
        assert.deepEqual((await tier(returned, b)).addons, []);
        assert.equal((await observeGrant(returned, next, a, { ...seat, revision: 40 })).status, 409);
        assert.equal((await observeGrant(returned, next, a, cancel(pro, 2))).status, 201);
        assert.equal((await tier(returned, a)).tier, 'plus');
        assert.equal((await observeGrant(returned, next, a, cancel(plus, 2))).status, 201);
        assert.equal(await tier(returned, a), null);
        assert.equal((await call(returned, a, 'POST /export')).status, 403);
    } finally {
        await Promise.allSettled(fleet.map(w => w.dispose()));
        await admin()`delete from gop_stage.runs where id in (${run},${next})`;
    }
});

test('a single dispatcher limits concurrent billing and releases slots on failure', async () => {
    const dispatch = grantDispatcher();
    const barrier = Promise.withResolvers();
    let attempts = 0;
    const pending = Array.from({ length: 6 }, (_, index) => dispatch(async () => {
        attempts++;
        await barrier.promise;
        if (index === 0) throw new Error('Failed delivery');
        return index;
    }));
    await assert.rejects(dispatch(() => null), /queue full/);
    assert.equal(attempts, 2);
    barrier.resolve();
    const results = await Promise.allSettled(pending);
    assert.equal(results[0].status, 'rejected');
    assert.deepEqual(results.slice(1).map(r => r.value), [1, 2, 3, 4, 5]);
    assert.equal(attempts, 6);
});

test('competing workers share the final export across paid tiers', {
    skip: process.env.GOP_STAGE_MODE !== 'synthetic',
}, async () => {
    const env = process.env;
    const admin = client(env.GOP_STAGE_HOST, 'gop_migrate11', env.GOP_STAGE_OPERATOR);
    const [pin] = await admin`select current_setting('neon.project_id') as project,
        current_setting('neon.branch_id') as branch, current_user as role`;
    assert.deepEqual(pin, { project: env.GOP_STAGE_PROJECT, branch: env.GOP_STAGE_BRANCH, role: 'gop_migrate11' });
    const run = randomUUID();
    const day = currentDay();
    const records = ['plus', 'pro', 'analyst', 'program', 'agency'].map(product => {
        const subject = actor();
        const scope = ['program', 'agency'].includes(product) ? { scope: 'Synthetic PLAN' } : {};
        return { actor: subject, name: 'Synthetic PLAN', day, used: 99,
            grants: [purchase(subject, product, scope)] };
    });
    const fleet = [], timings = [];
    try {
        await loadPortfolios(admin, run, records);
        for (let i = 0; i < 3; i++) {
            fleet.push(runtime(script, {
                STAGE: 'synthetic', STORE: 'neon', COOKIE: key, SIGNING: signing,
                RUN: run, HOST: env.GOP_STAGE_HOST, WORKER: env.GOP_STAGE_WORKER, BILLING: env.GOP_STAGE_BILLING,
            }));
        }
        for (const record of records) {
            const subject = record.actor;
            const before = await call(fleet[0], subject);
            assert.equal(before.data.used, 99);
            assert.equal(before.data.access.tier, record.grants[0].product);
            const results = await Promise.all(fleet.map(async worker => {
                const start = performance.now();
                const result = await call(worker, subject, 'POST /export');
                timings.push(performance.now() - start);
                return result.status;
            }));
            assert.deepEqual(results.sort(), [200, 429, 429]);
            for (const worker of fleet) {
                const read = await call(worker, subject);
                assert.equal(read.status, 200);
                assert.equal(read.data.used, 100);
            }
        }
        assert.equal(day, currentDay(), 'repeat away from UTC rollover');
    } finally {
        await Promise.allSettled(fleet.map(w => w.dispose()));
        // Each client has a bounded fetch lifetime. Cleanup needs its own deadline.
        const cleanup = client(env.GOP_STAGE_HOST, 'gop_migrate11', env.GOP_STAGE_OPERATOR);
        const removed = await cleanup`delete from gop_stage.runs where id=${run} returning id`;
        assert.equal(removed.length, 1);
    }
    timings.sort((x, y) => x - y);
    const ms = p => Math.ceil(timings[Math.ceil(p * timings.length) - 1]);
    console.log('GATES_OK local worker export samples=%d p50=%d p95=%d ms', timings.length, ms(.5), ms(.95));
});
