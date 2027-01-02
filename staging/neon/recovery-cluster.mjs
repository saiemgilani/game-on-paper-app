// Test-only physical recovery. Never attach to an existing database or data directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync,
    readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';

const host = '127.0.0.1';
const database = 'gop_worker_trial';
const win = process.platform === 'win32';
const secret = () => randomBytes(24).toString('hex');

async function freePort() {
    const server = createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, host, resolve));
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

export async function recoveryCluster({ sessions = false } = {}) {
    const bin = process.env.GOP_TRIAL_BIN;
    if (process.env.NODE_ENV !== 'test' || process.env.GOP_STAGE_MODE ||
        !['recovery', 'failover'].includes(process.env.GOP_TRIAL_MODE) || !bin || !isAbsolute(bin)) {
        throw new Error('Expected isolated recovery test and absolute PostgreSQL bin path');
    }
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
        /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE|LANG)$/i.test(k)));
    function execute(tool, ...args) {
        return execFileSync(join(bin, tool + (win ? '.exe' : '')), args, {
            env, windowsHide: true, encoding: 'utf8', stdio: tool === 'pg_ctl' ? 'ignore' : 'pipe', timeout: 45000,
        });
    }
    assert.match(execute('postgres', '--version'), /PostgreSQL\) 17\./);
    const port = await freePort();
    const passwords = { gop_migrate11: secret(), gop_worker11: secret(), gop_billing11: secret(), gop_route_reader: secret() };
    if (sessions) passwords.gop_session11 = secret();
    const password = secret();
    const root = mkdtempSync(join(tmpdir(), 'gop-wal-'));
    const source = join(root, 'source'), backup = join(root, 'backup');
    const broken = join(root, 'interrupted'), target = join(root, 'target');
    const peer = join(root, 'standby'), spare = join(root, 'spare');
    const log = dir => dir + '.log';
    function start(dir, listen) {
        execute('pg_ctl', '-D', dir, '-l', log(dir), '-w', '-t', '30', '-o',
            '-h 127.0.0.1 -p ' + listen + ' -c hot_standby=' + (dir === peer || dir === spare ? 'on' : 'off') +
            ' -c wal_keep_size=64MB', 'start');
    }
    function stop(dir) {
        if (existsSync(join(dir, 'postmaster.pid'))) execute('pg_ctl', '-D', dir, '-w', '-m', 'fast', 'stop');
    }
    function close() {
        const errors = [];
        for (const dir of [broken, target, spare, peer, source]) {
            try { stop(dir); } catch (err) { errors.push(err); }
        }
        if (errors.length) throw new AggregateError(errors, 'Check disposable PostgreSQL shutdown');
        rmSync(root, { recursive: true, maxRetries: 4 });
    }
    async function admin(listen, db, fn) {
        // pg_ctl can return during promotion. Retry only the connection, never a statement.
        for (let i = 0; ; i++) {
            const client = new Client({ host, port: listen, database: db, user: 'trial',
                password, ssl: false, connectionTimeoutMillis: 3000 });
            try {
                await client.connect();
            } catch (error) {
                if (error.code !== '57P03' || i >= 50) throw error;
                await sleep(100);
                continue;
            }
            try { return await fn(client); } finally { await client.end(); }
        }
    }
    try {
        const pw = join(root, 'pw');
        writeFileSync(pw, password, { mode: 0o600 });
        execute('initdb', '-D', source, '-U', 'trial', '-E', 'UTF8', '--locale=C',
            '--auth=scram-sha-256', '--pwfile=' + pw);
        unlinkSync(pw);
        start(source, port);
        await admin(port, 'postgres', async db => {
            await db.query('create database gop_worker_trial');
            for (const [role, value] of Object.entries(passwords)) {
                // Fixed role names, locally generated hex passwords.
                await db.query("create role " + role + " login noinherit password '" + value + "'");
            }
        });
        await admin(port, database, async db => {
            await db.query('create schema gop_stage authorization gop_migrate11');
            await db.query('set role gop_migrate11');
            const files = ['schema.sql', 'queue.sql', 'private-access.sql'];
            if (sessions) files.push('private-session.sql');
            for (const file of files) {
                await db.query(readFileSync(new URL(file, import.meta.url), 'utf8'));
            }
        });
    } catch (err) {
        close();
        throw err;
    }
    function snapshot() {
        stop(source);
        cpSync(source, backup, { recursive: true });
        start(source, port);
    }
    async function recover(run) {
        const listen = await freePort();
        assert.notEqual(listen, port);
        const { rows } = await admin(port, database, async db => {
            const result = await db.query("with fence as materialized (select pg_current_wal_flush_lsn() as cutoff " +
                "from gop_stage.runs where id=$1 and phase='frozen') " +
                "select cutoff, pg_walfile_name(cutoff) as last from fence", [run]);
            await db.query('select pg_switch_wal()');
            return result;
        });
        assert.equal(rows.length, 1);
        const { cutoff, last } = rows[0];
        assert.match(cutoff, /^[0-9A-F]+\/[0-9A-F]+$/);
        function prepare(dir) {
            cpSync(backup, dir, { recursive: true });
            // Replay only local segments in pg_wal. No remote archive or standby.
            appendFileSync(join(dir, 'postgresql.conf'), "\nrestore_command='" + (win ? 'cmd /c exit 1' : 'false') +
                "'\nrecovery_target_lsn='" + cutoff + "'\nrecovery_target_action='promote'\n");
            writeFileSync(join(dir, 'recovery.signal'), '');
        }
        prepare(broken);
        // A startup notification can precede the terminal recovery error.
        try { start(broken, listen); } catch (error) {
            if (error.status !== 1) throw error;
        }
        for (let i = 0; i < 50 && existsSync(join(broken, 'postmaster.pid')); i++) await sleep(100);
        assert.ok(!existsSync(join(broken, 'postmaster.pid')));
        assert.match(readFileSync(log(broken), 'utf8'), /recovery ended before configured recovery target was reached/);
        prepare(target);
        const wal = join(source, 'pg_wal');
        for (const file of readdirSync(wal)) {
            if (/^[0-9A-F]{24}$/.test(file) && file <= last) {
                copyFileSync(join(wal, file), join(target, 'pg_wal', file));
            }
        }
        // The recovery decision must not depend on the original server.
        stop(source);
        assert.ok(stopped(source), 'Original server still running');
        start(target, listen);
        const check = await admin(listen, database, db => db.query(
            "select not pg_is_in_recovery() and pg_last_wal_replay_lsn() >= $2::pg_lsn as replayed " +
            "from gop_stage.runs where id=$1 and phase='frozen'", [run, cutoff]));
        assert.equal(check.rows[0]?.replayed, true);
        return listen;
    }

    // Only this disposable test controller can restart these data directories.
    // An unreachable socket is never evidence of death. Use the managed process,
    // an exclusive promotion claim and durable app admission fences on both copies.
    const lockedHba = 'host all trial 127.0.0.1/32 scram-sha-256\nhost all all 127.0.0.1/32 reject\n';
    let pair;
    async function waitFor(check, reason) {
        for (let i = 0; i < 100; i++) {
            if (await check()) return;
            await sleep(100);
        }
        throw new Error(reason);
    }
    async function replicate() {
        // A new standby is seeded only from the current writer. The retired
        // directory stays intact, isolated and available for comparison.
        assert.ok(!pair || pair.peer === peer);
        const primary = pair?.peer ?? source;
        const listen = pair?.receiver ?? port;
        const standby = pair ? spare : peer;
        const receiver = await freePort();
        assert.notEqual(receiver, listen);
        const relay = secret();
        const action = pair ? 'alter' : 'create';
        await admin(listen, database, c => c.query(
            action + " role trial_relay login replication password '" + relay + "'"));
        stop(primary);
        cpSync(primary, standby, { recursive: true });
        writeFileSync(join(standby, 'pg_hba.conf'), lockedHba);
        writeFileSync(join(standby, 'standby.signal'), '');
        appendFileSync(join(standby, 'postgresql.conf'), "\nprimary_conninfo='host=127.0.0.1 port=" +
            listen + " user=trial_relay password=" + relay + " application_name=trial_peer sslmode=disable'\n");
        start(primary, listen);
        start(standby, receiver);
        await admin(listen, database, async c => {
            await waitFor(async () => (await c.query("select from pg_stat_replication " +
                "where application_name='trial_peer' and state='streaming'")).rowCount === 1,
            'Standby did not join');
            appendFileSync(join(primary, 'postgresql.conf'),
                "\nsynchronous_standby_names='trial_peer'\nsynchronous_commit='remote_apply'\n");
            await c.query('select pg_reload_conf()');
            await waitFor(async () => (await c.query("select from pg_stat_replication where " +
                "sync_state='sync' and application_name='trial_peer' and " +
                "current_setting('synchronous_commit')='remote_apply'")).rowCount === 1,
            'Synchronous replay unavailable');
        });
        pair = { source: primary, port: listen, peer: standby, receiver };
    }
    function stopped(source) {
        try { execute('pg_ctl', 'status', '-D', source); }
        catch (error) {
            if (error.status !== 3) throw error;
            return !existsSync(join(source, 'postmaster.pid'));
        }
        return false;
    }
    const freeze = async (listen, run) => admin(listen, database, async c => {
        const result = await c.query("update gop_stage.runs set phase='frozen' where id=$1 " +
            "and phase='active' and not exists (select from gop_stage.runs " +
            "where id<>$1 and phase<>'returned')", [run]);
        assert.equal(result.rowCount, 1);
    });
    // Verify the admission fence independently of application status codes.
    async function verifyFence(listen) {
        for (const user of ['gop_worker11', 'gop_billing11', 'gop_route_reader']) {
            const client = new Client({ host, port: listen, database, user, password: passwords[user],
                ssl: false, connectionTimeoutMillis: 3000 });
            try { await assert.rejects(client.connect(), { code: '28000' }); }
            finally { await client.end(); }
        }
    }
    async function admissionRules(dir, listen, rules) {
        writeFileSync(join(dir, 'pg_hba.conf'), rules);
        await admin(listen, database, async c => {
            const { rows: [row] } = await c.query(
                'select pg_conf_load_time()::text as loaded, pg_reload_conf() as requested');
            assert.equal(row.requested, true);
            await waitFor(async () => (await c.query(
                'select pg_conf_load_time()>$1 as ready', [row.loaded])).rows[0].ready,
            'Admission rules did not reload');
        });
    }
    async function failover(run, actor, probe) {
        const { source, port, peer, receiver } = pair;
        const originalHba = readFileSync(join(source, 'pg_hba.conf'));
        await verifyFence(receiver);
        async function markPosition(previous = '0/0') {
            const result = await admin(port, database, c => c.query(
                "select pg_current_wal_flush_lsn() as cutoff, system_identifier from pg_control_system() " +
                "where pg_current_wal_flush_lsn() > $2::pg_lsn " +
                "and exists (select from gop_stage.runs where id=$1 and phase='active') " +
                "and exists (select from pg_stat_replication where application_name='trial_peer' " +
                "and state='streaming' and sync_state='sync')", [run, previous]));
            assert.equal(result.rowCount, 1, 'No newer synchronous writer position');
            return result.rows[0];
        }
        const mark = await markPosition();
        async function caughtUp(cutoff) {
            return admin(receiver, database, async c => {
                const { rows } = await c.query(
                    "select from pg_control_system() where system_identifier=$1 and pg_is_in_recovery() " +
                    "and pg_last_wal_replay_lsn()>=$2::pg_lsn and not pg_is_wal_replay_paused() " +
                    "and exists (select from gop_stage.runs where id=$3 and phase='active') " +
                    "and not exists (select from gop_stage.billing_queue where result is null)",
                    [mark.system_identifier, cutoff, run]);
                return rows.length === 1;
            });
        }
        async function eligible(cutoff) {
            if (!stopped(source)) throw new Error('Unconfirmed primary stop');
            if (!await caughtUp(cutoff)) throw new Error('Incomplete replay');
        }
        async function promote() {
            // Both controllers finish probing before the blocking pg_ctl call.
            // Claim before any process change. Leave the claim on failure.
            writeFileSync(source + '.claim', run, { flag: 'wx' });
            await Promise.resolve();
            if (!stopped(source)) throw new Error('Primary restarted before fencing');
            writeFileSync(join(source, 'pg_hba.conf'),
                'host all gop_migrate11 127.0.0.1/32 scram-sha-256\n' + lockedHba);
            appendFileSync(join(source, 'postgresql.conf'), "\nsynchronous_standby_names=''\n");
            start(source, port);
            await freeze(port, run);
            await verifyFence(port);
            await admin(receiver, database, async c => {
                assert.equal((await c.query('select pg_promote(true, 15) as ok')).rows[0].ok, true);
            });
            await freeze(receiver, run);
            // Both SQL phases are now frozen. Only the target admits app roles.
            await admissionRules(peer, receiver, originalHba);
            return receiver;
        }
        await assert.rejects(eligible(mark.cutoff), /Unconfirmed primary stop/);
        await waitFor(() => caughtUp(mark.cutoff), 'Replay behind the observed flush position');
        async function monitor(cutoff) {
            await waitFor(() => stopped(source), 'Primary loss not confirmed');
            await assert.rejects(eligible('FFFFFFFF/FFFFFFFF'), /Incomplete replay/);
            await Promise.all([eligible(cutoff), eligible(cutoff)]);
            const results = await Promise.allSettled([promote(), promote()]);
            for (const attempt of results) {
                if (attempt.status === 'rejected' && attempt.reason.code !== 'EEXIST') throw attempt.reason;
            }
            const winners = results.filter(r => r.status === 'fulfilled');
            assert.equal(winners.length, 1);
            assert.equal(results.find(r => r.status === 'rejected').reason.code, 'EEXIST');
            return winners[0].value;
        }
        // Inject an abrupt PostgreSQL stop with the run still active, without
        // informing the monitor that the primary has stopped.
        const user = 'gop_worker11';
        const pending = new Client({ host, port, database, user, password: passwords[user],
            ssl: false, connectionTimeoutMillis: 3000 });
        await pending.connect();
        try {
            // New logins fail while an existing session can still commit. A
            // probe through the Worker alone cannot establish writer death.
            await admissionRules(source, port,
                'host replication trial_relay 127.0.0.1/32 scram-sha-256\n' + lockedHba);
            await verifyFence(port);
            await probe();
            await assert.rejects(eligible(mark.cutoff), /Unconfirmed primary stop/);
            assert.equal(existsSync(source + '.claim'), false);
            const name = peer === spare ? 'Synthetic C' : 'Synthetic B';
            const ack = await pending.query(
                "select gop_stage.request($1,$2,'rename',$3) as result", [run, actor, { name }]);
            assert.equal(ack.rows[0].result.status, 200);
            const latest = await markPosition(mark.cutoff);
            assert.equal(latest.system_identifier, mark.system_identifier);
            await waitFor(() => caughtUp(latest.cutoff), 'Retained session write missing');
            await pending.query('begin');
            const { rows } = await pending.query(
                "select gop_stage.request($1,$2,'erase','{}') as attempt", [run, actor]);
            assert.equal(rows[0].attempt.status, 200);
            // The acknowledged earlier cancellation must survive. This uncommitted
            // erasure must be rolled back on both the standby and the old primary.
            // PostgreSQL can send an administrative shutdown before the socket
            // closes. pg may signal both events for this interrupted transaction.
            const failures = [];
            let ended = false;
            pending.on('error', error => failures.push(error));
            pending.once('end', () => { ended = true; });
            const observed = monitor(latest.cutoff);
            try { execute('pg_ctl', '-D', source, '-w', '-m', 'immediate', 'stop'); }
            catch (error) {
                await observed.catch(() => {});
                throw error;
            }
            const winner = await observed;
            await waitFor(() => ended, 'The old session is still open');
            assert.ok(failures.length > 0);
            for (const error of failures) {
                assert.ok(['57P01', 'ECONNRESET'].includes(error.code) ||
                    error.message === 'Connection terminated unexpectedly', error);
            }
            return winner;
        } finally { await pending.end(); }
    }
    const automatic = process.env.GOP_TRIAL_MODE === 'failover';
    return { port, passwords, snapshot: automatic ? replicate : snapshot,
        recover: automatic ? failover : recover, automatic, close };
}
