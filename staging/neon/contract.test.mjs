import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import test from 'node:test';

import { client } from './database.mjs';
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
const { mintProCookie } = await cookies();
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
            run, phase: 'frozen', subject: a, erased: false, profile: seed(0).profile,
            views: {}, entitlement: null, day: currentDay(), used: 97,
        };
        const tombstone = { ...row, subject: b, erased: true, used: 0 };
        const prepare = (target, rows = [row, tombstone]) =>
            prepareReturn(run, [a, b], rows, target, sessions);
        for (const change of [{ run: randomUUID() }, { phase: 'active' }, { subject: b }]) {
            await assert.rejects(prepare(left, [{ ...row, ...change }, tombstone]), /manifest/);
        }
        await assert.rejects(prepare(right, [{ ...row, used: null }, tombstone]), /Incomplete/);
        await assert.rejects(prepare({ ...left, r2: {
            put() { throw new Error('interruption'); },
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
    const admin = client(host, 'gop_migrate11', operator);
    const [{ ok }] = await admin`select current_setting('neon.project_id')=${project}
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
            r2: { put() { throw new Error('Interrupted copy'); }, delete: k => target.r2.delete(k) },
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
