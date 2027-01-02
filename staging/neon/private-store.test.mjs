import { privatePool } from './private-trial.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { accountBinding, billingBinding } from './private-store.mjs';
import { account, drainBilling, observe } from './database.mjs';
const run = randomUUID(), actor = 'fixture-' + 'a'.repeat(32);
const bind = handler => ({ fetch: (url, options) => handler(new Request(url, options)) });
const call = (handler, args, batch = run) => handler(new Request('https://store.invalid/execute',
    { method: 'POST', body: JSON.stringify({ args, run: batch }) }));

test('private role and batch boundaries reject unknown operations before SQL', async () => {
    let attempts = 0;
    const pool = { query() { attempts++; throw Error('private diagnostic'); } };
    const read = accountBinding(pool, run), billing = billingBinding(pool, run);
    for (const [handler, args] of [[read, ['dispatch', null]], [read, [actor, 'query', {}]],
        [read, ['other', 'read', {}]], [billing, [actor, 'erase', {}]], [billing, ['dispatch', '0']],
        [billing, ['enqueue', actor, true, []]]]) {
        assert.equal((await call(handler, args)).status, 400);
    }
    assert.equal((await call(read, [actor, 'read', {}], randomUUID())).status, 400);
    assert.equal(attempts, 0);
    const failed = await call(read, [actor, 'read', {}]);
    assert.equal(failed.status, 503);
    assert.equal(await failed.text(), '');
    assert.equal(attempts, 1);
});

test('private Worker uses separate roles, preserves large job IDs and drains without fallback', async () => {
    const result = value => ({ rows: [{ result: value }] });
    const calls = [];
    const env = { STAGE: 'synthetic', STORE: 'private-pg', RUN: run,
        ACCOUNTS: bind(accountBinding({ query(sql, params) {
            assert.match(sql, /stage.request/);
            assert.deepEqual(params, [run, actor, 'read', '{}']);
            return result({ status: 200 });
        } }, run)),
        PURCHASES: bind(billingBinding({ query(sql, params) {
            calls.push(params);
            return result(sql.includes('enqueue') ? { job: '9007199254740993' }
                : params[1] === null ? null : { status: 201 });
        } }, run)) };
    assert.equal((await account(env, actor, 'read')).status, 200);
    assert.equal(await observe(env, actor, {}), 201);
    assert.deepEqual(await drainBilling(env), []);
    assert.deepEqual(calls, [[run, actor, true, '{}'], [run, '9007199254740993'], [run, null]]);
    for (const bad of [{ STAGE: 'production' }, { HOST: 'mixed' }, { ACCOUNTS: null }]) {
        await assert.rejects(account({ ...env, ...bad }, actor, 'read'));
    }
});

test('private pool requires trial DNS, trusted CA and separate roles', async () => {
    const host = 'private-pair-ha64-12345678ab-do-user-123456-0.a.db.ondigitalocean.com';
    const env = { GOP_DO_STAGE_HOST: host, GOP_DO_CA: '-----BEGIN CERTIFICATE-----',
        GOP_TRIAL_MODE: 'private-do', NODE_ENV: 'test' };
    for (const bad of [{ NODE_ENV: 'production' }, { GOP_STAGE_MODE: 'live' }, { GOP_DO_CA: '' },
        { GOP_DO_STAGE_HOST: host.slice(8) }, { GOP_DO_STAGE_HOST: host + '.invalid' }]) {
        assert.throws(() => privatePool('gop_worker11', 'fixture', { ...env, ...bad }));
    }
    assert.throws(() => privatePool('admin', 'fixture', env));
    for (const user of ['gop_session11', 'gop_worker11', 'gop_billing11']) {
        const pool = privatePool(user, 'fixture', env);
        assert.equal(pool.options.database, 'gop_synthetic_ha');
        assert.equal(pool.options.user, user);
        assert.equal(pool.options.max, 2);
        assert.equal(pool.options.ssl.rejectUnauthorized, true);
        await pool.end();
    }
});

test('private bindings never follow a redirect or retry a failed admission', async () => {
    let sent = 0;
    const env = { STAGE: 'synthetic', STORE: 'private-pg', RUN: run,
        PURCHASES: { fetch(url, init) {
            sent++;
            assert.equal(init.redirect, 'manual');
            return Response.redirect('https://fixture.invalid');
        } } };
    await assert.rejects(observe(env, actor, {}), /unavailable/);
    assert.equal(sent, 1);
});
