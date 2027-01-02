import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { listenPrivateTrial } from './private-listener.mjs';
import { Pool } from 'pg';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { recoveryCluster } from './recovery-cluster.mjs';
import { scheduledBundle } from './runtime.mjs';
import { privateBindings, privateRouter } from './private-gateway.mjs';

const id = (size = 32) => randomBytes(size).toString('hex');
const setup = () => ({ run: randomUUID(), actor: 'fixture-' + id(16), accountKey: id(),
    billingKey: id(), expires: Date.now() + 600000, cookie: id(), signing: id(), source: id(16), control: id() });

test('private router fixes credential, path, request size and run before storage', async () => {
    const config = setup();
    let calls = 0;
    const pool = { query() { calls++; return { rows: [{ result: { status: 200 } }] }; } };
    const route = privateRouter({ account: pool, billing: pool }, config.run, config);
    const payload = JSON.stringify({ run: config.run, args: [config.actor, 'read', {}] });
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
    const config = setup(), cluster = await recoveryCluster();
    const pools = {};
    let runtime, listener;
    try {
        for (const [key, user] of Object.entries({ account: 'gop_worker11', billing: 'gop_billing11', owner: 'gop_migrate11' })) {
            pools[key] = new Pool({ user, password: cluster.passwords[user], host: '127.0.0.1',
                database: 'gop_worker_trial', port: cluster.port, ssl: false, max: 2 });
        }
        await pools.owner.query("insert into gop_stage.runs values($1,'active')", [config.run]);
        await pools.owner.query("insert into gop_stage.accounts(run,subject,profile,day,used,grant_mode) " +
            "values($1,$2,$3,(now() at time zone 'UTC')::date,99,true)", [config.run, config.actor, { name: 'Synthetic A' }]);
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
            [401, 400, 403, 201, 200, 200, 200, 429, 200, 503, 503, 201, 200, 403, 409, 200, 404, 404]);
        assert.equal(reports[0].passed, true);
        const { rows } = await pools.owner.query("select erased and used=0 and profile='{}' and " +
            "not exists (select from gop_stage.billing_queue where run=$1) as clear " +
            "from gop_stage.accounts where run=$1 and subject=$2", [config.run, config.actor]);
        assert.deepEqual(rows, [{ clear: true }]);
    } finally {
        await runtime?.dispose();
        listener?.close();
        await Promise.all(Object.values(pools).map(pool => pool.end()));
        cluster.close();
    }
});
