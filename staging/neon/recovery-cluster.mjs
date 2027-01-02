// Test-only physical recovery. Never attach to an existing database or data directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync,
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

export async function recoveryCluster() {
    const bin = process.env.GOP_TRIAL_BIN;
    if (process.env.NODE_ENV !== 'test' || process.env.GOP_STAGE_MODE ||
        process.env.GOP_TRIAL_MODE !== 'recovery' || !bin || !isAbsolute(bin)) {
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
    const passwords = { gop_migrate11: secret(), gop_worker11: secret(), gop_billing11: secret() };
    const password = secret();
    const root = mkdtempSync(join(tmpdir(), 'gop-wal-'));
    const source = join(root, 'source'), backup = join(root, 'backup');
    const broken = join(root, 'interrupted'), target = join(root, 'target');
    const log = dir => dir + '.log';
    function start(dir, listen) {
        execute('pg_ctl', '-D', dir, '-l', log(dir), '-w', '-t', '30', '-o',
            '-h 127.0.0.1 -p ' + listen + ' -c hot_standby=off -c wal_keep_size=64MB', 'start');
    }
    function stop(dir) {
        if (existsSync(join(dir, 'postmaster.pid'))) execute('pg_ctl', '-D', dir, '-w', '-m', 'fast', 'stop');
    }
    function close() {
        const errors = [];
        for (const dir of [broken, target, source]) {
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
            for (const file of ['schema.sql', 'queue.sql']) {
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
        start(target, listen);
        const check = await admin(listen, database, db => db.query(
            "select not pg_is_in_recovery() and pg_last_wal_replay_lsn() >= $2::pg_lsn as replayed " +
            "from gop_stage.runs where id=$1 and phase='frozen'", [run, cutoff]));
        assert.equal(check.rows[0]?.replayed, true);
        return listen;
    }
    return { port, passwords, snapshot, recover, close };
}
