import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { listenPrivateTrial } from './private-listener.mjs';
import { Pool } from 'pg';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { recoveryCluster } from './recovery-cluster.mjs';
import { bundle, cookies, localRuntime, scheduledBundle } from './runtime.mjs';
import { privateBindings, privateRouter } from './private-gateway.mjs';

const id = (size = 32) => randomBytes(size).toString('hex');
const setup = () => ({ run: randomUUID(), enrollment: randomUUID(), actor: 'fixture-' + id(16), accountKey: id(),
    billingKey: id(), expires: Date.now() + 600000, cookie: id(), signing: id(), source: id(16), control: id() });

test('private router fixes credential, path, request size and run before storage', async () => {
    const config = setup();
    let calls = 0;
    const pool = { query() { calls++; return { rows: [{ result: { status: 200 } }] }; } };
    const route = privateRouter({ account: pool, billing: pool }, config.run, config);
    const payload = JSON.stringify({ run: config.run, args: [config.actor, 'read', {}, 100] });
    function send(key, path, body = payload) {
        return route(new Request('http://trial.invalid/v1/' + path, { method: 'POST', body,
            headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' } }));
    }
    assert.throws(() => privateBindings({}, { ...config, billingKey: config.accountKey }));
    assert.throws(() => privateRouter({}, config.run, { ...config, expires: Date.now() - 1 }));
    assert.equal((await send(config.billingKey, 'account')).status, 403);
    assert.equal((await send(config.accountKey, 'billing')).status, 403);
    assert.equal((await send(config.accountKey, 'account?query')).status, 404);
    assert.equal((await send(config.accountKey, 'account', 'x'.repeat(32769))).status, 400);
    assert.equal((await send(config.accountKey, 'account', payload.replace(config.run, randomUUID()))).status, 400);
    assert.equal(calls, 0);
    assert.equal((await send(config.accountKey, 'account')).status, 200);
    assert.equal(calls, 1);
    const slow = new Request('http://trial.invalid/v1/account', {
        method: 'POST', headers: { Authorization: 'Bearer ' + config.accountKey, 'Content-Type': 'application/json' },
        body: new ReadableStream({
            pull(controller) {
                config.expires = Date.now() - 1;
                controller.enqueue(new TextEncoder().encode(payload));
                controller.close();
            },
        }), duplex: 'half',
    });
    assert.equal((await route(slow)).status, 403);
    assert.equal(calls, 1);
});

test('private Worker refuses redirects and responses without a no-store policy', async () => {
    for (const response of [Response.redirect('https://fixture.invalid'), new Response('stale'),
        new Response('stale', { headers: { 'Cache-Control': 'x-no-store' } })]) {
        const { ACCOUNTS } = privateBindings({ fetch(_url, opts) {
            assert.equal(opts.redirect, 'manual');
            return response;
        } }, setup());
        assert.equal((await ACCOUNTS.fetch('https://store.invalid/execute', {
            method: 'POST', body: '{}',
        })).status, 503);
    }
});

test('scheduled Worker admits one synthetic lifecycle through the private service', {
    skip: process.env.GOP_TRIAL_MODE !== 'recovery',
}, async () => {
    const config = setup(), cluster = await recoveryCluster({ sessions: true });
    const pools = {};
    let runtime, listener;
    try {
        for (const [key, user] of Object.entries({ account: 'gop_session11', billing: 'gop_billing11', owner: 'gop_migrate11' })) {
            pools[key] = new Pool({ user, password: cluster.passwords[user], host: '127.0.0.1',
                database: 'gop_worker_trial', port: cluster.port, ssl: false, max: 2 });
        }
        await pools.owner.query("insert into gop_stage.runs values($1,'active')", [config.run]);
        await pools.owner.query("insert into gop_stage.accounts(run,subject,profile,day,used,grant_mode) " +
            "values($1,$2,$3,(now() at time zone 'UTC')::date,99,true)", [config.run, config.actor, { name: 'Synthetic A' }]);
        await enroll(pools.owner, config);
        const reports = [];
        listener = listenPrivateTrial(pools, config, report => reports.push(report));
        await once(listener, 'listening');
        const { address, port } = listener.address();
        assert.equal(address, '127.0.0.1');
        const host = 'http://' + address + ':' + port;
        runtime = new Miniflare(convertV4MiniflareOptions({
            host: '127.0.0.1', modules: true, script: await scheduledBundle(), compatibilityDate: '2026-05-24',
            compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
            kvNamespaces: ['SESSION'], bindings: { STAGE: 'synthetic', SETUP: JSON.stringify(config) },
            outboundService: () => assert.fail('Unexpected external request'),
            serviceBindings: { PROBE: async request => {
                const url = new URL(request.url);
                assert.equal(url.origin, 'http://trial.invalid');
                const reply = await fetch(host + url.pathname, {
                    method: request.method, headers: {
                        'Content-Type': request.headers.get('Content-Type') ?? '',
                        Authorization: request.headers.get('Authorization'),
                    }, body: await request.text(), redirect: 'manual',
                });
                return new Response(reply.status === 204 ? null : await reply.arrayBuffer(),
                    { status: reply.status, headers: { 'Cache-Control': reply.headers.get('Cache-Control') } });
            } },
        }));
        const worker = await runtime.getWorker();
        await worker.scheduled();
        await worker.scheduled();
        assert.equal(reports.length, 1);
        assert.deepEqual(reports[0].results.map(([status]) => status),
            [401, 400, 403, 201, 200, 200, 200, 429, 200, 503, 503, 201, 200, 403, 409, 200, 403, 404]);
        assert.equal(reports[0].passed, true);
        const { rows } = await pools.owner.query("select erased and used=0 and profile='{}' and " +
            "not exists (select from gop_stage.private_lease) and not exists (select from gop_stage.billing_queue where run=$1) as clear " +
            "from gop_stage.accounts where run=$1 and subject=$2", [config.run, config.actor]);
        assert.deepEqual(rows, [{ clear: true }]);
    } finally {
        await runtime?.dispose();
        listener?.close();
        await Promise.all(Object.values(pools).map(pool => pool.end()));
        cluster.close();
    }
});

async function enroll(owner, { run, actor, enrollment }) {
    await owner.query("insert into gop_stage.private_lease(batch,actor,enrollment,issued) " +
        "values($1,$2,$3,clock_timestamp() - interval '10 seconds')", [run, actor, enrollment]);
}

test('two Workers share sign-out even with stale KV, a lost reply and a read in flight', {
    skip: process.env.GOP_TRIAL_MODE !== 'recovery', timeout: 90000,
}, async () => {
    const config = setup(), cluster = await recoveryCluster({ sessions: true });
    const pools = {}, workers = [];
    const release = Promise.withResolvers(), started = Promise.withResolvers();
    try {
        for (const [key, user] of Object.entries({ account: 'gop_session11', billing: 'gop_billing11', owner: 'gop_migrate11' })) {
            pools[key] = new Pool({ user, password: cluster.passwords[user], host: '127.0.0.1',
                database: 'gop_worker_trial', port: cluster.port, ssl: false, max: 2 });
        }
        const { owner, account, billing } = pools;
        const { run, actor, cookie } = config;
        const other = 'fixture-' + id(16);
        await owner.query("insert into gop_stage.runs values($1,'active')", [run]);
        await owner.query("insert into gop_stage.accounts(run,subject,profile,day,used,grant_mode) " +
            "select $1,a,$2,current_date,0,true from unnest($3::text[]) a", [run, { name: 'Synthetic A' }, [actor, other]]);
        await enroll(owner, config);
        for (const sql of ["select * from gop_stage.accounts", "select * from gop_stage.private_lease",
            "select gop_stage.request(null,null,'read','{}')", "select gop_stage.dispatch(null,null)",
            "select gop_stage.private_signout(null,null,null,null)"]) {
            await assert.rejects(account.query(sql), { code: '42501' });
        }
        await assert.rejects(billing.query("select gop_stage.session_request(null,null,null,null,'read','{}')"),
            { code: '42501' });
        const [{ mintProCookie }, script] = await Promise.all([cookies(), bundle()]);
        const now = Math.floor(Date.now() / 1000);
        const token = (user, at) => mintProCookie(user + '@example.invalid', cookie, at);
        const signed = await token(actor, now - 2);
        let pause = false, drop = false;
        function spawn(cfg) {
            const route = privateRouter(pools, run, cfg);
            const { ACCOUNTS } = privateBindings({
                async fetch(url, options) {
                    const op = JSON.parse(options.body).args[1];
                    const response = await route(new Request(url, options));
                    if (op === 'read' && pause) {
                        pause = false;
                        started.resolve();
                        await release.promise;
                    }
                    if (op === 'signout' && drop) {
                        drop = false;
                        return new Response(null, { status: 503 });
                    }
                    return response;
                },
            }, cfg);
            const runtime = localRuntime(script, { STAGE: 'synthetic', STORE: 'private-session', RUN: run,
                COOKIE: cookie, SIGNING: config.signing }, () => assert.fail('Unexpected network'), undefined,
                undefined, {
                    account: async req => ACCOUNTS.fetch(req.url, { method: 'POST', body: await req.text() }),
                    billing: () => assert.fail('Account action used billing'),
                });
            workers.push(runtime);
            return async (path = '/me', method = 'GET', body, value = signed, origin = 'https://fixture.invalid') =>
                runtime.dispatchFetch('https://fixture.invalid' + path, { method, body, redirect: 'manual',
                    headers: { Cookie: 'gop_pro=' + value, Origin: origin, 'X-Confirm': 'erase' } });
        }
        const a = spawn(config), b = spawn(config);
        const signout = (fn, origin) => fn('/account/profile', 'POST',
            new URLSearchParams({ action: 'signout-all' }), signed, origin);
        assert.equal((await a()).status, 200);
        assert.equal((await b('/me', 'GET', undefined, await token(other, now - 2))).status, 403);
        assert.equal((await b('/me', 'GET', undefined, await token(actor, now - 60))).status, 403);
        assert.equal((await signout(a, 'https://other.invalid')).status, 403);
        assert.equal((await b('/me', 'PATCH', JSON.stringify({ name: 'Synthetic B' }))).status, 200);
        pause = true;
        const pending = b();
        await Promise.race([started.promise, pending.then(() => assert.fail('Read did not reach database'))]);
        drop = true;
        assert.equal((await signout(a)).status, 503);
        release.resolve();
        assert.equal((await pending).status, 403);
        for (const [path, method, body] of [['/me', 'GET'], ['/me', 'PATCH', '{"name":"Synthetic C"}'],
            ['/export', 'POST'], ['/me', 'DELETE']]) assert.equal((await b(path, method, body)).status, 403);
        const again = await signout(a);
        assert.equal(again.status, 303);
        assert.match(again.headers.get('set-cookie'), /Max-Age=0/i);
        assert.equal((await b()).status, 403);
        const replacement = { ...config, enrollment: randomUUID() };
        await owner.query("insert into gop_stage.private_lease(batch,actor,enrollment) values($1,$2,$3)",
            [run, actor, replacement.enrollment]);
        assert.equal((await signout(b)).status, 403);
        assert.equal((await b()).status, 403);
        const c = spawn(replacement);
        assert.equal((await c()).status, 403);
        // A new enrollment must require a genuinely newer sign-in.
        await owner.query('select pg_sleep(1.1)');
        const fresh = await token(actor, Math.floor(Date.now() / 1000));
        assert.equal((await c('/me', 'GET', undefined, fresh)).status, 200);
        await owner.query("update gop_stage.private_lease set started=started-interval '1 second'");
        assert.equal((await c('/me', 'GET', undefined, fresh)).status, 403);
        const { rows } = await owner.query("select profile->>'name' as name, used, erased from gop_stage.accounts " +
            "where run=$1 and subject=$2", [run, actor]);
        assert.deepEqual(rows, [{ name: 'Synthetic B', used: 0, erased: false }]);
    } finally {
        release.resolve();
        await Promise.all(workers.map(w => w.dispose()));
        await Promise.all(Object.values(pools).map(pool => pool.end()));
        cluster.close();
    }
});
