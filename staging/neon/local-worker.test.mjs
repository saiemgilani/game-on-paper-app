import { accountBinding, billingBinding } from './private-store.mjs';
import { privatePool } from './private-trial.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { accessRoute, withdrawRoute } from './private-access.mjs';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { recoveryCluster } from './recovery-cluster.mjs';
import { bundle, cookies, localRuntime } from './runtime.mjs';
import { checkedJournal } from './journal.mjs';
import { readCopy, restoreRevocations, sealRevocations, stores, writeCopy } from './transfer.mjs';
import { compareDecision } from './compare-decision.mjs';

const id = () => randomBytes(16).toString('hex');
const day = () => new Date().toISOString().slice(0, 10);
const role = { request: 'gop_worker11', enqueue: 'gop_billing11', dispatch: 'gop_billing11' };

function db(user, password, port) {
    if (process.env.NODE_ENV !== 'test' || process.env.GOP_STAGE_MODE ||
        !Number.isInteger(port) || port < 1024 || port > 65535 || !password) {
        throw new Error('Disposable local database required');
    }
    return new Pool({ host: '127.0.0.1', port, user, password, database: 'gop_worker_trial',
        max: 3, connectionTimeoutMillis: 3000, statement_timeout: 5000, ssl: false });
}

// Only these statements from database.mjs reach the disposable database.
// The protocol shim never forwards a URL or executes client-supplied SQL.
const statements = {
    request: 'select gop_stage.request($1, $2, $3, $4::jsonb) as result',
    enqueue: 'select gop_stage.enqueue($1, $2, $3, $4::jsonb) as result',
    dispatch: 'select gop_stage.dispatch($1, $2) as result',
};

async function transport(req, connections, outage) {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, 'https://api.c-17.us-east-1.aws.neon.tech/sql');
    const { query, params } = await req.json();
    const normalized = query.replace(/\s+/g, ' ').replace('( ', '(');
    const operation = Object.keys(statements).find(k => statements[k] === normalized);
    assert.ok(operation);
    const identity = new URL(req.headers.get('neon-connection-string'));
    assert.equal(identity.username, role[operation]);
    if (outage.has(operation)) return new Response(null, { status: 503 });
    const { rows } = await connections[identity.username].query(statements[operation], params);
    return Response.json({ command: 'SELECT', rowCount: rows.length,
        fields: [{ name: 'result', dataTypeID: 3802 }], rows: rows.map(r => [JSON.stringify(r.result)]) });
}

function issuer(actors, cutoff) {
    const source = (i, kind) => [kind, actors[i], id()].join(':');
    const sku = ['gop_plus_monthly', 'gop_pro_annual', 'gop_analyst_monthly', 'program', 'agency'];
    const data = sku.map((product, i) => ({ owner: actors[i], sku: product,
        source: source(i, i < 3 ? 'card' : 'invoice'), status: 'paid', revision: 1, livemode: false,
        expires: cutoff + 3600, ...(i >= 3 && { scope: 'Synthetic TEAM' }) }));
    data.push({ owner: actors[3], source: source(3, 'invoice'), sku: 'portal', parent: data[3].source,
        expires: cutoff + 1800, revision: 1, status: 'paid', livemode: false });
    // A separate Plus purchase outlives this member's Pro plan.
    data.push({ ...data[0], owner: actors[1], source: source(1, 'card'), expires: cutoff + 7200 });
    const history = data.map(item => ({ ...item, at: cutoff - 2 }));
    const context = { snapshot: 'fixture-' + id(), livemode: false, cutoff };
    function exportPages() {
        return [0, 1].map(i => ({ ...context, number: i + 1, has_more: i === 0,
            data: data.slice(i * 4, i * 4 + 4).map(r => ({ ...r })) }));
    }
    const paid = checkedJournal(exportPages(), { ...context, history, total: 7, changes: 7 });
    data[5] = { ...data[5], status: 'canceled', revision: 2 };
    history.push({ ...data[5], at: cutoff - 1 });
    const control = { ...context, history, total: 7, changes: 8 };
    assert.throws(() => checkedJournal(exportPages().slice(0, 1), control));
    const canceled = checkedJournal(exportPages(), control);
    return { paid, canceled };
}

test('two local Workers reconcile grants and recover a pending cancellation before handoff', {
    skip: process.env.GOP_TRIAL_MODE !== 'loopback',
}, () => exercise());

// Small synthetic fixtures only. Read all tables in one snapshot. Keep only a
// digest outside the source, including the table labels and duplicate rows.
async function checkpoint(pool) {
    const query = ['runs', 'accounts', 'events', 'grants', 'billing_queue', 'private_lease', 'private_signouts'].map(table =>
        "select '" + table + "' as relation, to_jsonb(t)::text as entry from gop_stage." + table + " t"
    ).join(' union all ');
    const { rows } = await pool.query('select * from (' + query +
        ') as records order by relation collate "C", entry collate "C"');
    assert.ok(rows.length);
    return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

test('recover after incomplete WAL and verify the restored Worker with the source offline', {
    skip: process.env.GOP_TRIAL_MODE !== 'recovery',
}, async () => {
    const cluster = await recoveryCluster();
    try { await exercise(cluster); } finally { cluster.close(); }
});

test('two standby promotions refuse login-only fences and preserve retained-session writes', {
    skip: process.env.GOP_TRIAL_MODE !== 'failover',
}, async () => {
    const cluster = await recoveryCluster();
    try { await exercise(cluster); } finally { cluster.close(); }
});

test('private Worker bindings use the isolated managed pair through transfer and cancellation', {
    skip: process.env.GOP_TRIAL_MODE !== 'private-do',
}, () => exercise(undefined, true));

async function exercise(cluster, managed = false) {
    const script = await bundle();
    const { mintProCookie } = await cookies();
    const run = randomUUID(), next = randomUUID();
    const signing = id() + id(), cookie = id() + id();
    const now = Math.floor(Date.now() / 1000), today = day();
    const actors = Array.from({ length: 6 }, () => 'fixture-' + id());
    const { paid, canceled } = issuer(actors, now);
    const passwords = cluster?.passwords ?? {
        gop_migrate11: process.env.GOP_TRIAL_OWNER,
        gop_worker11: process.env.GOP_TRIAL_WORKER,
        gop_billing11: process.env.GOP_TRIAL_BILLING,
    };
    const live = new Set();
    function open(port) {
        const pools = Object.fromEntries(Object.entries(passwords).map(([user, password]) =>
            [user, managed ? privatePool(user, password) : db(user, password, port)]));
        live.add(pools);
        return pools;
    }
    async function disconnect(pools) {
        live.delete(pools);
        await Promise.all(Object.values(pools).map(pool => pool.end()));
    }
    function connect(port) {
        return { port, pools: open(port), retired: false };
    }
    const origin = connect(cluster?.port ?? Number(process.env.GOP_TRIAL_PORT));
    let admin = origin.pools.gop_migrate11;
    const fleet = [];
    const outage = new Set();
    let unexpected;
    function spawn(batch, site = origin) {
        if (managed || process.env.GOP_TRIAL_MODE === 'loopback') {
            const billing = billingBinding(site.pools.gop_billing11, batch);
            const instance = localRuntime(script, { STAGE: 'synthetic', STORE: 'private-pg', RUN: batch,
                COOKIE: cookie, SIGNING: signing }, () => assert.fail('Unexpected outbound fetch'),
                undefined, undefined, {
                    account: accountBinding(site.pools.gop_worker11, batch),
                    billing: async request => {
                        if (outage.has((await request.clone().json()).args[0])) {
                            return new Response(null, { status: 503 });
                        }
                        return billing(request);
                    },
                });
            fleet.push(instance);
            return instance;
        }
        const instance = localRuntime(script, { STAGE: 'synthetic', STORE: 'neon', RUN: batch,
            COOKIE: cookie, SIGNING: signing, HOST: 'ep-fixture.c-17.us-east-1.aws.neon.tech',
            WORKER: id(), BILLING: id() }, async req => {
            try {
                return await transport(req, site.pools, outage);
            } catch (error) {
                if (site.checkingAdmission && error.code === '28000') site.loginDenied = true;
                else if (site.offline && error.code === 'ECONNREFUSED') site.refusals++;
                else if (!(site.retired && error.code === '28000')) unexpected ??= error;
                return new Response(null, { status: 503 });
            }
        });
        fleet.push(instance);
        return instance;
    }
    const enrollment = randomUUID(), restoredEnrollment = randomUUID();
    function privateWorker(site, batch, actor, afterRead = response => response, lease = batch === run ? enrollment : restoredEnrollment, afterWrite = response => response) {
        const key = id() + id(), withdrawKey = id() + id();
        const config = { run: batch, actor, enrollment: lease, expires: Date.now() + 120000 };
        const gateway = accessRoute(site.pools.gop_route_reader, { ...config, key });
        const withdrawal = withdrawRoute(site.pools.gop_worker11, { ...config, key: withdrawKey });
        const worker = localRuntime(script, {
            STAGE: 'synthetic', STORE: 'private-read', PRIVATE_KEY: key, PRIVATE_WITHDRAW_KEY: withdrawKey,
            PRIVATE_ACTOR: actor, COOKIE: cookie, RUN: batch,
        }, () => assert.fail('Unexpected outbound fetch'), async request => afterRead(await gateway(request)),
        async request => afterWrite(await withdrawal(request)));
        fleet.push(worker);
        return worker;
    }
    async function issueLease(batch, lease) {
        const { rows } = await admin.query("insert into gop_stage.private_lease(batch,actor,enrollment) " +
            "values ($1,$2,$3) returning floor(extract(epoch from issued))::integer as issued", [batch, actors[3], lease]);
        const issued = rows[0].issued;
        await new Promise(resolve => setTimeout(resolve, Math.max(0, (issued + 1) * 1000 - Date.now() + 20)));
        return issued;
    }
    async function access(worker, actor, issued) {
        const token = await mintProCookie(actor + '@example.invalid', cookie, issued);
        return send(worker, '/access', 'GET', { Cookie: 'gop_pro=' + token });
    }
    async function send(worker, path, method, headers, body) {
        const response = await worker.dispatchFetch('https://fixture.invalid' + path, { method, headers, body });
        if (unexpected) throw unexpected;
        assert.match(response.headers.get('cache-control'), /no-store/);
        return { status: response.status, data: await response.json() };
    }
    async function request(worker, actor, op = 'GET') {
        const token = await mintProCookie(actor + '@example.invalid', cookie);
        return send(worker, op === 'POST' ? '/export' : '/me', op, { Cookie: 'gop_pro=' + token });
    }
    function deliver(worker, { subject, ...grant }, batch = run) {
        const body = JSON.stringify({ type: 'fixture.grant', livemode: false, actor: subject, run: batch, grant, payment: 'paid' });
        const ts = Math.floor(Date.now() / 1000);
        const mac = createHmac('sha256', signing).update(ts + '.' + body).digest('hex');
        return send(worker, '/grant', 'POST', { 'Stripe-Signature': 't=' + ts + ',v1=' + mac }, body);
    }
    async function compare(batch, expected) {
        const { rows } = await admin.query('select gop_stage.reconcile_purchases($1,$2) as report',
            [batch, JSON.stringify(expected)]);
        return rows[0].report;
    }
    const clean = { missing: 0, unexpected: 0, changed: 0, pending: 0 };
    async function checkErased(subject, copies) {
        const rows = await admin.query(`select run from gop_stage.accounts
            where run=any($1::uuid[]) and subject=$2 and erased and ended and watermark=0
              and profile='{}' and entitlement is null and paid_until is null and views='{}' and used=0`,
        [copies, subject]);
        assert.equal(rows.rowCount, copies.length);
        for (const table of ['grants', 'events', 'billing_queue', 'private_lease', 'private_signouts']) {
            const fields = table.startsWith('private_') ? 'batch=any($1::uuid[]) and actor=$2'
                : 'run=any($1::uuid[]) and subject=$2';
            const result = await admin.query('select 1 from gop_stage.' + table + ' where ' + fields, [copies, subject]);
            assert.equal(result.rowCount, 0, table);
        }
    }
    const freeze = () => admin.query("update gop_stage.runs set phase='frozen' where id=$1 and phase='active'", [run]);
    async function assertFenced(site) {
        // A 503 alone could also mean a frozen run on an unfenced host.
        for (const service of ['gop_worker11', 'gop_billing11', 'gop_route_reader']) {
            await assert.rejects(site.pools[service].query('select 1'), { code: '28000' });
        }
    }
    async function recoverFrozen(site, batch, expected) {
        // A live failover can still acknowledge a late write. Compare that
        // case only after fencing. A frozen restore needs no further reads.
        const sealed = cluster.automatic ? null : await checkpoint(admin);
        await disconnect(site.pools);
        const port = await cluster.recover(batch, actors[0], async () => {
            site.pools = open(site.port);
            site.checkingAdmission = true;
            try {
                const blocked = spawn(batch, site);
                for (const call of [
                    () => request(blocked, actors[0], 'DELETE'),
                    () => deliver(blocked, paid[0], batch),
                ]) {
                    site.loginDenied = false;
                    assert.equal((await call()).status, 503);
                    assert.equal(site.loginDenied, true, 'Expected database login denial');
                }
            } finally {
                site.checkingAdmission = false;
                await disconnect(site.pools);
            }
        });
        if (cluster.automatic) {
            site.retired = true;
            site.pools = open(site.port);
            admin = site.pools.gop_migrate11;
            await assertFenced(site);
        } else {
            site.offline = true;
            site.refusals = 0;
            site.pools = open(site.port);
            for (const pool of Object.values(site.pools)) {
                await assert.rejects(pool.query('select 1'), { code: 'ECONNREFUSED' });
            }
        }
        const restored = connect(port);
        const expectedDigest = sealed ?? await checkpoint(admin);
        admin = restored.pools.gop_migrate11;
        assert.equal(await checkpoint(admin), expectedDigest, 'Restore differs from checkpoint');
        assert.deepEqual(await compare(batch, expected), clean);
        const oldSession = spawn(batch, restored);
        assert.equal((await request(oldSession, actors[0], 'POST')).status, 503);
        return restored;
    }
    let initialized = false;
    try {
        const destination = managed
            ? "current_database()='gop_synthetic_ha' and current_user='gop_migrate11' and " +
              "(select ssl from pg_stat_ssl where pid=pg_backend_pid()) and not pg_is_in_recovery() and " +
              "to_regclass('gop_stage.private_signouts') is not null and " +
              "to_regclass('gop_stage.private_lease') is not null and " +
              "to_regclass('gop_stage.billing_queue') is not null"
            : "current_database()='gop_worker_trial' and inet_server_addr()='127.0.0.1'::inet";
        const { rows } = await admin.query('select ' + destination +
            ' and not exists (select from gop_stage.runs) as ready');
        assert.equal(rows[0].ready, true);
        await admin.query("insert into gop_stage.runs values($1,'active')", [run]);
        initialized = true;
        for (const subject of actors) {
            await admin.query("insert into gop_stage.accounts(run,subject,profile,day,used,grant_mode) " +
                "values ($1,$2,$3,$4,99,true)", [run, subject, { name: 'Synthetic A' }, today]);
        }
        const left = spawn(run), right = spawn(run);
        for (const row of paid) assert.equal((await deliver(left, row)).status, 201);
        assert.deepEqual(await compare(run, paid), clean);
        const legacy = localRuntime(script, { STAGE: 'synthetic', STORE: 'legacy', COOKIE: cookie },
            async () => { throw new Error('No external calls'); });
        fleet.push(legacy);
        const original = await stores(legacy);
        const stop = new AbortController();
        const inspect = async (i, token, signal = stop.signal) => compareDecision(legacy, right,
            token ?? await mintProCookie(actors[i] + '@example.invalid', cookie), signal);
        const fixture = (i, n, portal = true) => ({
            profile: { name: 'Synthetic A' }, views: {}, erased: null, counter: { day: today, n },
            entitlement: i === 5 ? null : {
                tier: ['plus', 'pro', 'analyst', 'program', 'agency'][i],
                expires: new Date((now + 3600) * 1000).toISOString(),
                ...(i === 1 && { plusExpires: new Date((now + 7200) * 1000).toISOString() }),
                ...(i >= 3 && { team: 'Synthetic TEAM' }),
                ...(i === 3 && portal && { addons: ['portal'] }),
            },
        });
        const beforeCompare = await checkpoint(admin);
        const fallback = async (batch, seconds) => (await admin.query(
            "select gop_stage.effective($1,$2,to_timestamp($3)) as access",
            [batch, actors[1], now + seconds])).rows[0].access;
        assert.equal((await fallback(run, 3600)).tier, 'plus');
        assert.equal(await fallback(run, 7200), null);
        for (let i = 0; i < actors.length; i++) {
            const seed = fixture(i, 99);
            await writeCopy(original, actors[i], seed);
            assert.equal(await inspect(i), 'match', 'initial account ' + i);
            assert.deepEqual(await readCopy(original, actors[i]), seed);
        }
        assert.equal(await checkpoint(admin), beforeCompare);
        if (cluster) {
            await disconnect(origin.pools);
            await cluster.snapshot();
            origin.pools = open(cluster.port);
            admin = origin.pools.gop_migrate11;
        }
        for (const [i, tier] of ['plus', 'pro', 'analyst', 'program', 'agency'].entries()) {
            const actor = actors[i];
            const account = await request(right, actor);
            assert.equal(account.data.access.tier, tier);
            if (i > 2) assert.equal(account.data.access.team, 'Synthetic TEAM');
            if (i === 3) assert.deepEqual(account.data.access.addons, ['portal']);
            const attempts = await Promise.all([left, right].map(w => request(w, actor, 'POST')));
            assert.deepEqual(attempts.map(r => r.status).sort(), [200, 429]);
        }
        assert.equal((await request(right, actors[5], 'POST')).status, 403);
        assert.equal(await inspect(0), 'quota');
        for (let i = 0; i < 5; i++) {
            await writeCopy(original, actors[i], fixture(i, 100));
            assert.equal(await inspect(i), 'match');
        }
        let receiptAfterRestart;
        const privateReader = cluster && privateWorker(origin, run, actors[3]);
        if (privateReader) {
            assert.equal((await access(privateReader, actors[3])).status, 503);
            const issued = await issueLease(run, enrollment);
            await assert.rejects(origin.pools.gop_worker11.query("select * from gop_stage.private_lease"), { code: '42501' });
            const unrelated = await origin.pools.gop_worker11.query(
                "select gop_stage.private_withdraw($1,$2,$3,$4) as ended", [run, actors[1], enrollment, issued + 1]);
            assert.equal(unrelated.rows[0].ended, false);
            assert.equal((await access(privateReader, actors[3], issued)).status, 503);
            assert.equal((await access(privateReader, actors[3], issued + 3600)).status, 503);
            const other = await origin.pools.gop_route_reader.query(
                "select gop_stage.private_access($1,$2,$3,$4) as result", [run, actors[1], enrollment, issued + 1]);
            assert.equal(other.rows[0].result.status, 403);
            for (const sql of ["select gop_stage.private_withdraw(null,null,null,null)", "select * from gop_stage.accounts", "delete from gop_stage.private_lease",
                "select gop_stage.request(null,null,'export','{}')"]) {
                await assert.rejects(origin.pools.gop_route_reader.query(sql), { code: '42501' });
            }
            assert.equal((await send(privateReader, '/access', 'GET', {})).status, 401);
            assert.equal((await access(privateReader, actors[1])).status, 403);
            assert.deepEqual(await access(privateReader, actors[3]), { status: 200, data: { tier: 'program' } });
        }
        // Simulate a transport failure between admission and dispatch.
        outage.add('dispatch');
        assert.equal((await deliver(left, canceled[5])).status, 503);
        assert.equal((await request(right, actors[3])).status, 503);
        assert.deepEqual(await compare(run, canceled), { ...clean, changed: 1, pending: 1 });
        assert.equal(await inspect(3), 'held');
        if (privateReader) assert.equal((await access(privateReader, actors[3])).status, 503);
        await assert.rejects(freeze(), /drain billing/);
        outage.clear();
        const restarted = spawn(run);
        assert.equal((await deliver(restarted, canceled[5])).status, 201);
        assert.deepEqual(await compare(run, canceled), clean);
        assert.deepEqual((await request(right, actors[3])).data.access.addons, []);
        assert.equal(await inspect(3), 'access');
        await writeCopy(original, actors[3], fixture(3, 100, false));
        assert.equal(await inspect(3), 'match');
        assert.equal((await request(left, actors[5], 'DELETE')).status, 200);
        assert.equal(await inspect(5), 'identity');
        await writeCopy(original, actors[5], { profile: null, views: null, entitlement: null, erased: '1', counter: null });
        assert.equal(await inspect(5), 'denied');
        const oldCookie = await mintProCookie(actors[2] + '@example.invalid', cookie);
        const replay = w => send(w, '/me', 'GET', { Cookie: 'gop_pro=' + oldCookie });
        assert.equal((await replay(left)).status, 200);
        const marker = 'pro:since:' + actors[2] + '@example.invalid';
        await (await stores(left)).kv.put(marker, String(now + 3600));
        await (await stores(right)).kv.put(marker, String(now - 120));
        assert.equal((await replay(left)).status, 401);
        await original.kv.put(marker, String(now + 3600));
        assert.equal(await inspect(2, oldCookie), 'identity');
        stop.abort();
        assert.equal(await inspect(2, oldCookie), 'held');
        if (!cluster?.automatic) assert.equal((await freeze()).rowCount, 1);
        const sources = [left, right, restarted];
        if (privateReader) sources.push(privateReader);
        const snapshot = await sealRevocations(actors, await Promise.all(sources.map(stores)), next);
        const restored = cluster ? await recoverFrozen(origin, run, canceled) : origin;
        const target = spawn(next, restored);
        await restoreRevocations(actors, await stores(target), next, snapshot.archive, snapshot.digest);
        assert.equal((await request(target, actors[0])).status, 503);
        await admin.query('select gop_stage.handoff($1,$2,$3)', [run, next, actors]);
        assert.deepEqual(await compare(next, canceled), clean);
        assert.equal((await fallback(next, 3600)).tier, 'plus');
        assert.equal(await fallback(next, 7200), null);
        if (privateReader) {
            assert.equal((await access(privateReader, actors[3])).status, 503);
            const reader = privateWorker(restored, next, actors[3]);
            await restoreRevocations(actors, await stores(reader), next, snapshot.archive, snapshot.digest);
            const revoked = privateWorker(restored, next, actors[2]);
            await restoreRevocations(actors, await stores(revoked), next, snapshot.archive, snapshot.digest);
            assert.equal((await access(revoked, actors[2])).status, 401);
            assert.equal((await access(reader, actors[3])).status, 503);
            await admin.query("update gop_stage.private_lease set batch=$1", [next]);
            // A matching identity alone cannot reactivate the copied lease.
            assert.equal((await access(reader, actors[3])).status, 503);
            await admin.query("delete from gop_stage.private_lease");
            const firstSecond = await issueLease(next, restoredEnrollment);
            assert.equal((await access(reader, actors[3], firstSecond)).status, 503);
            assert.deepEqual(await access(reader, actors[3]), { status: 200, data: { tier: 'program' } });
            let returned = 0;
            const inFlight = privateWorker(restored, next, actors[3], async response => {
                assert.equal(response.status, 200);
                if (++returned === 2) await (await stores(inFlight)).kv.put('pro:since:' + actors[3] + '@example.invalid', String(now + 3600));
                return response;
            });
            await restoreRevocations(actors, await stores(inFlight), next, snapshot.archive, snapshot.digest);
            const afterSignOut = await access(inFlight, actors[3]);
            assert.equal(returned, 2);
            assert.deepEqual(afterSignOut, { status: 401, data: {} });
            await (await stores(reader)).kv.put('pro:since:' + actors[3] + '@example.invalid', String(now + 3600));
            assert.equal((await access(reader, actors[3])).status, 401);

            // Neither isolated KV store saw the central withdrawal. One
            // read already has its first valid response when it commits.
            const stale = privateWorker(restored, next, actors[3]);
            const stamp = Math.floor(Date.now() / 1000);
            const token = await mintProCookie(actors[3] + '@example.invalid', cookie, stamp);
            const headers = { Cookie: 'gop_pro=' + token, 'X-Confirm': 'withdraw', Origin: 'https://fixture.invalid' };
            const withdraw = async worker => send(worker, '/withdraw', 'POST', headers);
            assert.equal((await send(stale, '/withdraw', 'POST', { ...headers, Origin: 'https://wrong.invalid' })).status, 403);
            assert.equal((await send(stale, '/withdraw', 'POST', { Cookie: headers.Cookie })).status, 403);
            assert.equal((await send(stale, '/withdraw', 'POST', headers, 'reject')).status, 403);
            const responses = [];
            const pending = privateWorker(restored, next, actors[3], async response => {
                responses.push(response.status);
                if (responses.length === 1) responses.push((await withdraw(stale)).status);
                return response;
            });
            assert.equal((await access(stale, actors[3], stamp)).status, 200);
            assert.deepEqual(await access(pending, actors[3], stamp), { status: 503, data: {} });
            assert.deepEqual(responses, [200, 200, 503]);
            assert.equal((await access(stale, actors[3], stamp)).status, 503);
            const renewal = randomUUID();
            await issueLease(next, renewal);
            assert.equal((await withdraw(stale)).status, 503);
            assert.equal((await access(stale, actors[3])).status, 503);
            const fresh = privateWorker(restored, next, actors[3], undefined, renewal);
            assert.equal((await withdraw(fresh)).status, 503);
            assert.equal((await access(fresh, actors[3], stamp)).status, 503);
            assert.deepEqual(await access(fresh, actors[3]), { status: 200, data: { tier: 'program' } });
            const actor = actors[3];
            const address = actor + '@example.invalid';
            const newStamp = Math.floor(Date.now() / 1000);
            const formHeaders = { Origin: 'https://fixture.invalid', 'Content-Type': 'application/x-www-form-urlencoded',
                Cookie: 'gop_pro=' + await mintProCookie(address, cookie, newStamp) };
            const submit = (worker, body = 'action=signout-all', headers = formHeaders, path = '/account/profile') =>
                worker.dispatchFetch('https://fixture.invalid' + path, { method: 'POST', headers, body, redirect: 'manual' });
            const checkRedirect = (reply, location, clear) => {
                assert.equal(reply.status, 303);
                assert.equal(reply.headers.get('location'), location);
                assert.match(reply.headers.get('Cache-Control'), /no-store/);
                const value = reply.headers.get('set-cookie');
                assert.ok(value?.startsWith('gop_pro='));
                assert.equal(/max-age=0(?:;|$)/i.test(value), clear);
                return value.split(';')[0];
            };
            for (const body of ['action=delete','action=signout-all&action=email','action=signout-all&email=x']) {
                assert.equal((await submit(fresh, body)).status, 403);
            }
            assert.equal((await submit(fresh, undefined, { ...formHeaders, Origin: 'https://wrong.invalid' })).status, 403);
            assert.equal((await submit(fresh, undefined, { ...formHeaders, Cookie: '' })).status, 401);
            checkRedirect(await submit(fresh, '', formHeaders, '/pro/logout'), '/', true);
            assert.equal((await access(fresh, actor, newStamp)).status, 200);
            await new Promise(resolve => setTimeout(resolve, Math.max(0, (newStamp + 1) * 1000 - Date.now() + 20)));
            const elsewhere = privateWorker(restored, next, actor, undefined, renewal);
            const cutoffKey = 'pro:since:' + address;
            let count = 0;
            const holding = privateWorker(restored, next, actor, async response => {
                if (++count === 1) {
                    assert.equal(response.status, 200);
                    const current = checkRedirect(await submit(fresh), '/account?profile=signed-out-all#account-profile', false);
                    assert.ok(current !== formHeaders.Cookie);
                    assert.equal((await send(fresh, '/access', 'GET', { Cookie: current })).status, 503);
                }
                return response;
            }, renewal);
            assert.deepEqual(await access(holding, actor, newStamp), { status: 503, data: {} });
            assert.equal(count, 2);
            assert.ok(Number(await (await stores(fresh)).kv.get(cutoffKey)) > newStamp);
            assert.equal((await access(fresh, actor, newStamp)).status, 401);
            assert.equal(await (await stores(elsewhere)).kv.get(cutoffKey), null);
            assert.equal((await access(elsewhere, actor, newStamp)).status, 503);

            // Lose the reply after commit. A matching retry may clear cookies
            // but must neither mint another session nor touch a later lease.
            const retryLease = randomUUID();
            await issueLease(next, retryLease);
            assert.equal((await submit(elsewhere)).status, 503);
            const retryAt = Math.floor(Date.now() / 1000);
            const retryHeaders = { ...formHeaders, Cookie: 'gop_pro=' + await mintProCookie(address, cookie, retryAt) };
            let lost = false;
            const retry = privateWorker(restored, next, actor, undefined, retryLease, response => {
                assert.equal(response.status, 200);
                if (lost) return response;
                lost = true;
                return new Response(null, { status: 503 });
            });
            assert.equal((await submit(retry, undefined, retryHeaders)).status, 503);
            assert.equal(lost, true);
            assert.equal(await (await stores(retry)).kv.get(cutoffKey), null);
            assert.equal((await access(retry, actor, retryAt)).status, 503);
            checkRedirect(await submit(retry, undefined, retryHeaders), '/', true);
            assert.ok(Number(await (await stores(retry)).kv.get(cutoffKey)) >= retryAt);
            assert.equal((await admin.query('select count(*)::int n from gop_stage.private_signouts')).rows[0].n, 1);
            const oldReceipt = (site, lease, issued) => site.pools.gop_worker11.query(
                'select gop_stage.private_signout($1,$2,$3,$4) as result', [next, actor, lease, issued]
            ).then(({rows}) => rows[0].result);
            assert.equal(await oldReceipt(restored, renewal, newStamp), 'denied');
            assert.equal(await oldReceipt(restored, retryLease, retryAt - 1), 'denied');
            assert.equal(await oldReceipt(restored, retryLease, retryAt), 'replayed');
            await admin.query("update gop_stage.private_signouts set ended=now()-interval '16 minutes'");
            assert.equal(await oldReceipt(restored, retryLease, retryAt), 'denied');
            if (cluster.automatic) {
                // Replay a valid receipt to a new writer. It must retain the
                // withdrawal without authorizing a retry on the replacement.
                await admin.query("update gop_stage.private_signouts set ended=clock_timestamp()");
                assert.equal(await oldReceipt(restored, retryLease, retryAt), 'replayed');
                receiptAfterRestart = site => oldReceipt(site, retryLease, retryAt);
            }
            for (const role of ['gop_worker11','gop_route_reader']) {
                await assert.rejects(restored.pools[role].query('select * from gop_stage.private_signouts'), {code:'42501'});
            }
        }
        if (cluster?.automatic) assert.equal((await request(target, actors[0])).data.profile.name, 'Synthetic B');
        assert.equal((await replay(target)).status, 401);
        assert.equal((await request(target, actors[5])).status, 404);
        for (const actor of [actors[0], actors[1], actors[3], actors[4]]) {
            assert.equal((await request(target, actor)).data.used, 100);
            assert.equal((await request(target, actor, 'POST')).status, 429);
        }
        for (const old of [left, right, restarted]) assert.equal((await request(old, actors[0], 'POST')).status, 503);
        if (origin.offline) assert.equal(origin.refusals, 3);
        if (cluster) {
            assert.equal((await request(spawn(run, restored), actors[0], 'POST')).status, 503);
            const account = (await request(target, actors[3])).data;
            assert.equal(account.access.team, 'Synthetic TEAM');
            assert.deepEqual(account.access.addons, []);
            if (cluster.automatic) {
                await disconnect(restored.pools);
                await cluster.snapshot();
                restored.pools = open(restored.port);
                admin = restored.pools.gop_migrate11;
            }
            // A distinct import with the same subject must survive. Seed a
            // lease for the deleted actor only in the cold restore drill.
            const unrelated = randomUUID();
            await admin.query("insert into gop_stage.runs(id,phase) values($1,'returned')", [unrelated]);
            await admin.query("insert into gop_stage.accounts(run,subject,profile,day,used) " +
                "values($1,$2,$3,$4,9)", [unrelated, actors[4], {name:'Separate'}, today]);
            if (!cluster.automatic) {
                await admin.query('insert into gop_stage.private_lease(batch,actor) values($1,$2)', [next, actors[4]]);
            }
            // An interrupted erase must leave all copies and purchases intact.
            const beforeErase = await checkpoint(admin);
            const session = await restored.pools.gop_worker11.connect();
            try {
                await session.query('begin');
                const deletion = await session.query(statements.request, [next, actors[4], 'erase', '{}']);
                assert.equal(deletion.rows[0].result.status, 200);
                await session.query('rollback');
            } finally {
                session.release(true);
            }
            assert.equal(await checkpoint(admin), beforeErase);
            assert.equal((await request(target, actors[4], 'DELETE')).status, 200);
            await checkErased(actors[4], [run, next]);
            assert.equal((await admin.query("select 1 from gop_stage.accounts where run=$1 and subject=$2 " +
                "and not erased and profile->>'name'='Separate' and used=9", [unrelated, actors[4]])).rowCount, 1);
            await admin.query('delete from gop_stage.runs where id=$1', [unrelated]);
            assert.equal((await request(target, actors[4])).status, 404);
            assert.equal((await deliver(left, paid[4])).status, 503);
            if (origin.offline) assert.equal(origin.refusals, 4);
        }
        if (cluster?.automatic) {
            // The second standby was seeded *before* the deletion. Only replay
            // from the new writer can carry this committed erasure forward.
            const remaining = canceled.filter(grant => grant.subject !== actors[4]);
            const finalRun = randomUUID();
            const finalSnapshot = await sealRevocations(actors, [await stores(target)], finalRun);
            const replacement = await recoverFrozen(restored, next, remaining);
            assert.equal((await admin.query("select count(*)::int n from gop_stage.private_signouts")).rows[0].n, 1);
            assert.equal((await admin.query("select count(*)::int n from gop_stage.private_lease")).rows[0].n, 0);
            assert.equal(await receiptAfterRestart(replacement), 'denied');
            const finalWorker = spawn(finalRun, replacement);
            await restoreRevocations(actors, await stores(finalWorker), finalRun, finalSnapshot.archive, finalSnapshot.digest);
            assert.equal((await request(finalWorker, actors[0])).status, 503);
            await admin.query('select gop_stage.handoff($1,$2,$3)', [next, finalRun, actors]);
            assert.deepEqual(await compare(finalRun, remaining), clean);
            assert.equal((await replay(finalWorker)).status, 401);
            for (const actor of [actors[4], actors[5]]) {
                assert.equal((await request(finalWorker, actor)).status, 404);
            }
            assert.equal((await deliver(finalWorker, paid[4], finalRun)).status, 404);
            assert.equal((await request(finalWorker, actors[0], 'POST')).status, 429);
            assert.deepEqual((await request(finalWorker, actors[3])).data.access.addons, []);
            for (const [old, batch, site] of [[left, run, origin], [target, next, restored]]) {
                await assertFenced(site);
                assert.equal((await request(old, actors[0], 'DELETE')).status, 503);
                assert.equal((await deliver(old, paid[0], batch)).status, 503);
                assert.equal((await request(spawn(batch, replacement), actors[0])).status, 503);
            }
            const finalAccount = (await request(finalWorker, actors[0])).data;
            assert.equal(finalAccount.used, 100);
            assert.equal(finalAccount.profile.name, 'Synthetic C');
            assert.deepEqual(await compare(finalRun, remaining), clean);
            // Verify the replacement can actually commit a write.
            assert.equal((await request(finalWorker, actors[1], 'DELETE')).status, 200);
            await checkErased(actors[1], [run, next, finalRun]);
            await checkErased(actors[4], [run, next, finalRun]);
            assert.equal((await request(finalWorker, actors[1])).status, 404);
            assert.deepEqual(await compare(finalRun, remaining.filter(g => g.subject !== actors[1])), clean);
        }
        assert.equal(today, day(), 'repeat away from UTC rollover');
    } finally {
        await Promise.allSettled(fleet.map(w => w.dispose()));
        try {
            if (initialized && !cluster) await admin.query('delete from gop_stage.runs where id=$1 or id=$2', [run, next]);
        } finally {
            await Promise.all([...live].map(disconnect));
        }
    }
}
