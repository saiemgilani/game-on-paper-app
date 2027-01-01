import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { client } from './database.mjs';
import { checkedJournal, readJournal } from './journal.mjs';
import { loadPortfolios } from './portfolio.mjs';
import { schedule } from './schedule.mjs';

const fixture = () => 'fixture-' + randomUUID().replaceAll('-', '');
const snapshot = fixture();
const cards = ['plus', 'analyst', 'pro'].flatMap(t => ['monthly', 'annual'].map(p => 'gop_' + t + '_' + p));
const skus = [...cards, 'program', 'agency', 'portal', 'dossier'];
const owners = [fixture(), fixture()];
const sources = skus.map((_, i) => (i < 6 ? 'card:' : 'invoice:') +
    owners[i % 2] + ':' + randomUUID().replaceAll('-', ''));
const expires = Math.floor(Date.now() / 1000) + 7200;
const records = skus.map((sku, i) => ({
    source: sources[i], owner: owners[i % 2], sku, expires, revision: 2,
    status: i === 2 || i === 9 ? 'canceled' : 'paid', livemode: false,
    ...(i === 6 || i === 7 ? { scope: 'Synthetic X' } : {}),
    ...(i >= 8 ? { parent: sources[i - 2] } : {}),
}));
const cutoff = expires - 7200;
const control = {
    snapshot, cutoff, total: 10, changes: 20, livemode: false,
    history: sources.flatMap((source, i) => [2, 1].map(revision => ({
        source, revision, owner: owners[i % 2], at: cutoff - 2 + revision, expires,
        sku: skus[i], livemode: false,
        status: revision === 2 && [2, 9].includes(i) ? 'canceled' : 'paid',
        ...(i === 6 || i === 7 ? { scope: 'Synthetic X' } : {}),
        ...(i >= 8 ? { parent: sources[i - 2] } : {}),
    }))),
};
const pages = [0, 4, 8].map((offset, i) => ({
    snapshot, cutoff, livemode: false, number: i + 1, has_more: i !== 2, data: records.slice(offset, offset + 4),
}));

test('control roster detects incomplete exports, foreign parents and live records', () => {
    assert.equal(readJournal(pages, sources, snapshot).length, 10);
    for (const damage of [
        p => { p.pop(); p.at(-1).has_more = false; },
        p => { p[0].data[0].livemode = true; },
        p => { p[1].snapshot = fixture(); },
        p => { p[2].data[0].parent = sources[7]; },
        p => { p[0].data[0].sku = 'other'; },
        p => { p[0].data[1] = p[0].data[0]; },
        p => { p[0].number = 2; },
        p => { p[0].data[1] = null; },
        p => { p[1].data[2].scope = null; },
        p => { p[2].data[1].parent = ''; },
        p => { p[0].data[0].revision = -1; },
        p => { p[0].data[0].owner = owners[1]; },
    ]) {
        const copy = structuredClone(pages);
        damage(copy);
        assert.throws(() => readJournal(copy, sources, snapshot), /Invalid synthetic/);
    }
});

test('polls continue after interruption without reporting a clean run', async () => {
    const events = [];
    let attempts = 0;
    const success = await schedule({ ticks: 3, wait: async () => {}, emit: e => events.push(e),
        poll: async () => {
            if (!attempts++) throw new Error('sensitive transport error');
            return attempts === 2 ? [201, 409] : [];
        } });
    assert.equal(success, false);
    assert.deepEqual(events, [{ tick: 1, unavailable: true },
        { tick: 2, processed: 2, rejected: 1 }, { tick: 3, processed: 0, rejected: 0 }]);
    await assert.rejects(schedule({ ticks: 121 }), /Invalid tick/);
});

test('scheduled recovery and independent paginated export', {
    skip: process.env.GOP_STAGE_GATES !== 'synthetic', timeout: 210000,
}, async () => {
    const env = process.env;
    assert.equal(env.GOP_STAGE_MODE, 'synthetic');
    assert.deepEqual(JSON.parse(env.GOP_STAGE_SKUS).sort(), [...cards].sort());
    const run = randomUUID();
    const admin = () => client(env.GOP_STAGE_HOST, 'gop_migrate11', env.GOP_STAGE_OPERATOR);
    const [guard] = await admin()`select current_setting('neon.project_id') as project,
        current_setting('neon.branch_id') as branch, current_user as role,
        not exists(select from gop_stage.runs) and to_regnamespace('sdv_access') is null as isolated`;
    assert.deepEqual(guard, { project: env.GOP_STAGE_PROJECT, branch: env.GOP_STAGE_BRANCH,
        role: 'gop_migrate11', isolated: true });
    const expected = checkedJournal(pages, control);
    const reconcile = async () => (await admin()`select gop_stage.reconcile_purchases(
        ${run},${JSON.stringify(expected)}::jsonb) as report`)[0].report;
    async function runner(ticks) {
        const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
            /^(PATH|SYSTEMROOT|TEMP|TMP|GOP_STAGE_(PROJECT|BRANCH|MODE|HOST|BILLING))$/i.test(key)));
        const { stdout } = await promisify(execFile)(process.execPath,
            [fileURLToPath(new URL('./schedule.mjs', import.meta.url))],
            { windowsHide: true, timeout: 45000, env: { ...clean, GOP_STAGE_RUN: run, GOP_STAGE_TICKS: String(ticks) } });
        const rows = stdout.trim().split('\n').map(s => JSON.parse(s));
        assert.equal(rows.length, ticks);
        assert.ok(rows.every(r => r.rejected === 0));
        return rows.reduce((total, r) => total + r.processed, 0);
    }
    const enqueue = async (i, revision) => {
        const sql = client(env.GOP_STAGE_HOST, 'gop_billing11', env.GOP_STAGE_BILLING);
        const grant = { source: sources[i], revision,
            product: ['plus', 'plus', 'analyst', 'analyst', 'pro', 'pro', 'program', 'agency', 'portal', 'dossier'][i],
            canceled: revision === 2 && [2, 9].includes(i), expires,
            ...(i === 6 || i === 7 ? { scope: 'Synthetic X' } : {}),
            ...(i >= 8 ? { parent: sources[i - 2] } : {}) };
        const [row] = await sql`select gop_stage.enqueue(${run},${owners[i % 2]},true,${JSON.stringify(grant)}::jsonb) as result`;
        assert.ok(row.result.job);
    };
    try {
        await loadPortfolios(admin(), run, owners.map(actor => ({
            actor, name: 'Synthetic X', day: new Date().toISOString().slice(0, 10), used: 0, grants: [],
        })));
        assert.equal(await runner(1), 0);
        // The first process has exited. No dispatcher is present for at least 90 seconds.
        for (let i = 0; i < 10; i++) await enqueue(i, 1);
        await sleep(45000);
        for (let i = 0; i < 9; i++) await enqueue(i, 2);
        await sleep(45000);
        const [age] = await admin()`select floor(extract(epoch from now()-min(queued_at)))::int as seconds
            from gop_stage.billing_queue where run=${run} and result is null`;
        assert.ok(age.seconds >= 90);
        assert.equal((await reconcile()).pending, 19);
        assert.equal(await runner(7), 19);
        assert.deepEqual(await reconcile(), { pending: 0, missing: 0, unexpected: 0, changed: 1 });
        // A withheld add-on cancellation is a real discrepancy even with an empty queue.
        await enqueue(9, 2);
        assert.equal(await runner(2), 1);
        assert.deepEqual(await reconcile(), { pending: 0, missing: 0, unexpected: 0, changed: 0 });
        console.log('GATES_OK backlog_seconds=' + age.seconds + ' drained=19 corrected=1');
    } finally {
        await admin()`delete from gop_stage.runs where id=${run}`;
    }
});

test('issuer history checks terminal state, scope, product, cutoff and every revision', () => {
    assert.equal(checkedJournal(pages, control).length, 10);
    for (const alter of [
        (p, c) => { c.history.pop(); },
        (p, c) => { c.history[1].sku = cards[4]; },
        (p, c) => { c.history[1].owner = fixture(); },
        (p, c) => { c.history[1].expires = -1; },
        (p, c) => { c.history[13].scope = 'Synthetic Y'; },
        (p, c) => { c.history[17].parent = sources[7]; },
        p => { Object.assign(p[2].data[1], { revision: 1, status: 'paid' }); },
        (p, c) => { c.history[0].at++; },
        (p, c) => { c.history[1].revision++; },
        (p, c) => { c.history[0].livemode = true; },
        (p, c) => { c.history[1].status = 'canceled'; },
        p => { p[0].cutoff--; },
        p => { p[0].data[0].sku = cards[1]; },
        p => { p[2].data[1].status = 'paid'; },
        p => { p[1].data[2].scope = 'Synthetic Y'; },
        p => { p[0].data[1].expires--; },
    ]) {
        const snapshotPages = structuredClone(pages);
        const journal = structuredClone(control);
        alter(snapshotPages, journal);
        assert.throws(() => checkedJournal(snapshotPages, journal), /control mismatch/);
    }
});
