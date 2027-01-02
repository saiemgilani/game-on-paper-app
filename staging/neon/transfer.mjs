// Operator-only. No imports from this module in either Worker.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const day = () => new Date().toISOString().slice(0, 10);

// The legacy quota reader resets any counter outside today's UTC date.
// Reject impossible and future dates on both sides of the handoff.
function quotaDay(value) {
    return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
        value <= day() && Number.isFinite(Date.parse(value)) &&
        new Date(value).toISOString().slice(0, 10) === value;
}

function paths(actor) {
    if (!/^fixture-[0-9a-f]{32}$/.test(actor)) throw new Error('Invalid account');
    const email = actor + '@example.invalid';
    const digest = createHash('sha256').update(email).digest('hex');
    return {
        profile: 'pro:acct:' + email, views: 'bill:subs:' + email,
        entitlement: 'pro:ent:' + email, erased: 'fixture:erased:' + actor,
        quota: 'quota/plus/' + digest + '.json',
    };
}

export async function stores(worker) {
    return { kv: await worker.getKVNamespace('SESSION'), r2: await worker.getR2Bucket('PRO_BUCKET') };
}

export async function readCopy({ kv, r2 }, actor) {
    const keys = paths(actor);
    const [profile, views, entitlement, erased, object] = await Promise.all([
        kv.get(keys.profile, 'json'), kv.get(keys.views, 'json'), kv.get(keys.entitlement, 'json'),
        kv.get(keys.erased), r2.get(keys.quota),
    ]);
    const counter = object ? await object.json() : null;
    return { profile, views, entitlement, erased, counter };
}

export async function writeCopy({ kv, r2 }, actor, copy) {
    const keys = paths(actor);
    // Even a partial erasure must never reopen a prior account.
    if (copy.erased) await kv.put(keys.erased, '1');
    else if (await kv.get(keys.erased)) throw new Error('Refusing resurrection');
    for (const field of ['profile', 'views', 'entitlement']) {
        if (copy[field] === null) await kv.delete(keys[field]);
        else await kv.put(keys[field], JSON.stringify(copy[field]));
    }
    if (copy.counter) await r2.put(keys.quota, JSON.stringify(copy.counter));
    else await r2.delete(keys.quota);
}

function manifest(actors) {
    if (!actors.length || new Set(actors).size !== actors.length) throw new Error('Invalid manifest');
    for (const actor of actors) paths(actor);
}

// The session invalidation watermark stays in KV. A fresh Worker namespace
// must not bring back signed-out sessions. No sign-in writes during the drill.
function marker(actor) {
    return 'pro:since:' + actor + '@example.invalid';
}

function watermark(value) {
    if (value === null) return 0;
    if (typeof value !== 'string' || !/^[1-9][0-9]{0,11}$/.test(value)) {
        throw new Error('Malformed revocation watermark');
    }
    return Number(value);
}

function validAttempt(id) {
    return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
}

// Capture after sign-in writers stop. Retain the digest independently of
// the serialized copy. One handoff ID per attempt, including retries.
export async function sealRevocations(actors, sources, handoff) {
    manifest(actors);
    if (!Array.isArray(sources) || !sources.length ||
        new Set(sources.map(s => s.kv)).size !== sources.length ||
        !validAttempt(handoff)) {
        throw new Error('Invalid revocation sources or handoff');
    }
    const rows = [];
    for (const actor of actors) {
        const values = await Promise.all(sources.map(s => s.kv.get(marker(actor))));
        rows.push([actor, Math.max(...values.map(watermark))]);
    }
    const archive = JSON.stringify({ handoff, rows });
    return { archive, digest: createHash('sha256').update(archive).digest('hex') };
}

// Restore into an offline namespace only. Retrying a partial write is safe.
export async function restoreRevocations(actors, target, handoff, archive, digest) {
    manifest(actors);
    if (!validAttempt(handoff) || typeof archive !== 'string' || createHash('sha256').update(archive).digest('hex') !== digest) {
        throw new Error('Changed revocation archive');
    }
    const snapshot = JSON.parse(archive);
    if (snapshot.handoff !== handoff || !Array.isArray(snapshot.rows) ||
        snapshot.rows.length !== actors.length || !actors.every((actor, i) => {
            const row = snapshot.rows[i];
            return Array.isArray(row) && row.length === 2 && row[0] === actor &&
                Number.isSafeInteger(row[1]) && row[1] >= 0 && row[1] < 1e12;
        })) throw new Error('Wrong revocation handoff or manifest');
    for (const [actor, since] of snapshot.rows) {
        const key = marker(actor);
        if (since > watermark(await target.kv.get(key))) {
            await target.kv.put(key, String(since));
            if (await target.kv.get(key) !== String(since)) throw new Error('Revocation copy failed');
        }
    }
}

export async function copyRevocations(actors, source, target) {
    const handoff = randomUUID();
    const { archive, digest } = await sealRevocations(actors, [source], handoff);
    await restoreRevocations(actors, target, handoff, archive, digest);
}

// The runner stops the legacy writer before loading. The synthetic migration
// supports one self-serve subscription and one daily export counter.
export async function load(sql, run, actors, source) {
    manifest(actors);
    if (await source.kv.get('fixture:frozen') !== run) throw new Error('Legacy writer still available');
    const rows = [];
    for (const actor of actors) {
        const copy = await readCopy(source, actor);
        const { counter, profile, entitlement, views } = copy;
        const sub = 'sub_' + actor.replace('-', '_');
        const view = views?.[sub];
        if (copy.erased || !profile || !views || !counter || !Number.isInteger(counter.n)
            || !quotaDay(counter.day)
            || (view && (!Number.isSafeInteger(view.at) || view.at <= 0
                || view.customer !== 'cus_' + actor.replace('-', '_')
                || !/^gop_(plus|pro|analyst)_(annual|monthly)$/.test(view.plan) || !['active','canceled'].includes(view.status)))
            || Object.keys(views).some(id => id !== sub)
            || (entitlement && (entitlement.tier !== view?.plan?.split('_')[1] || entitlement.sub !== sub
                || ['plusSub','plusExpires','team','contract','addons'].some(k => k in entitlement)
                || !Number.isFinite(Date.parse(entitlement.expires)) || view?.status !== 'active'))) {
            throw new Error('Unsupported legacy snapshot');
        }
        rows.push({ actor, profile, views, entitlement, counter,
            watermark: Math.floor((view?.at ?? 0) / 1000), ended: view?.status === 'canceled' });
    }
    await sql.transaction(tx => [
        tx`insert into gop_stage.runs values(${run},'loading')`,
        ...rows.map(({ actor, profile, views, entitlement, counter, watermark, ended }) => tx`
            insert into gop_stage.accounts(run,subject,profile,views,entitlement,paid_until,day,used,watermark,ended)
            values(${run},${actor},${JSON.stringify(profile)},${JSON.stringify(views)},
                ${entitlement ? JSON.stringify(entitlement) : null},${entitlement?.expires ?? null},
                ${counter.day},${counter.n},${watermark},${ended})`),
        tx`update gop_stage.runs set phase='active' where id=${run} and phase='loading'`,
    ]);
}

export async function freeze(sql, run) {
    const rows = await sql`update gop_stage.runs set phase='frozen'
        where id=${run} and phase='active' returning id`;
    if (rows.length !== 1) throw new Error('No active writer');
}

export async function restore(sql, run, actors, target, sessionSource) {
    manifest(actors);
    const rows = await sql`select a.run,r.phase,a.grant_mode,subject,profile,views,entitlement,erased,used,day::text as day
        from gop_stage.accounts a join gop_stage.runs r on r.id=a.run
        where a.run=${run} and r.phase='frozen'`;
    await prepareReturn(run, actors, rows, target, sessionSource);
    const result = await sql`update gop_stage.runs set phase='returned'
        where id=${run} and phase='frozen' returning id`;
    if (result.length !== 1) throw new Error('Rollback not verified');
    await target.kv.put('fixture:returned', run);
}

// The trusted coordinator fetches the frozen rows once. Each replica verifies
// its own copy without receiving SQL credentials or permission to serve it.
export async function prepareReturn(run, actors, rows, target, sessionSource) {
    manifest(actors);
    if (rows.length !== actors.length || new Set(rows.map(row => row.subject)).size !== actors.length
        || rows.some(row => row.run !== run || row.phase !== 'frozen' || !actors.includes(row.subject))) {
        throw new Error('Frozen manifest mismatch');
    }
    if (rows.some(row => row.grant_mode !== false)) throw new Error('Independent grants require a grant-aware target');
    if (rows.some(row => typeof row.erased !== 'boolean' || !Number.isInteger(row.used)
        || row.used < 0 || row.used > 100 || !quotaDay(row.day)
        || !row.profile || !row.views || row.entitlement === undefined)) {
        throw new Error('Incomplete frozen row');
    }
    if (!run || await target.kv.get('fixture:returned') !== null) {
        throw new Error('Expected a sealed target');
    }
    await copyRevocations(actors, sessionSource, target);
    const receipt = createHash('sha256');
    for (const row of [...rows].sort((a, b) => a.subject.localeCompare(b.subject))) {
        const copy = row.erased
            ? { erased: '1', profile: null, views: null, entitlement: null, counter: null }
            : { erased: null, profile: row.profile, views: row.views,
                entitlement: row.entitlement, counter: { day: row.day, n: row.used } };
        await writeCopy(target, row.subject, copy);
        if (!isDeepStrictEqual(await readCopy(target, row.subject), copy)) {
            throw new Error('Incomplete rollback');
        }
        const since = await target.kv.get('pro:since:' + row.subject + '@example.invalid');
        receipt.update(JSON.stringify([run, row.subject, since, copy]));
    }
    return receipt.digest('hex');
}
